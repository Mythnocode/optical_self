"""Comparable four-lens regressors with one physical feature contract and split."""
import copy
import json
import math
from pathlib import Path
from time import perf_counter
from uuid import uuid4

import numpy as np
import torch
from torch import nn

from canvas_bilstm import PATHS, TARGET

NAMES = ("BiLSTM", "RF", "XGBoost")
FEATURES = PATHS + ["size_log_signed", "curvature_mismatch", "gaussian_overlap"]


def features(vector, physics):
    # The paraxial estimate uses design inputs only, never a simulation label.
    r = physics["size_ratio"]
    c = physics["curvature_mismatch"]
    return [*vector, math.log(r), c, 4 / ((r + 1/r)**2 + (2*c*r)**2)]


def design(project, vector):
    from machine_learning.features.coupling_physics import derive_coupling_physics_features
    from shared_contracts.project import ProjectSnapshot
    p = copy.deepcopy(project)
    for i in range(0, 8, 2):
        p["surfaces"][i].update(radius_mm=float(vector[i]), distance_to_next_mm=float(vector[i+1]))
    return features(vector, derive_coupling_physics_features(ProjectSnapshot.model_validate(p)))


class LensNet(nn.Module):
    """Each token is one lens. Keep lens order and concatenate global beam features."""
    def __init__(self):
        super().__init__()
        self.lstm = nn.LSTM(2, 24, batch_first=True, bidirectional=True)
        self.head = nn.Sequential(nn.Linear(4*48+3, 48), nn.SiLU(), nn.Linear(48, 1), nn.Sigmoid())

    def forward(self, x):
        seq, _ = self.lstm(x[:, :8].reshape(-1, 4, 2))
        return self.head(torch.cat((seq.flatten(1), x[:, 8:]), dim=1)).flatten()


def stats(y, pred):
    delta = pred - y
    variance = float(np.var(y))
    return dict(r2=float(1-np.mean(delta**2)/variance) if variance > 1e-14 else 0.,
                mae=float(np.mean(abs(delta))), rmse=float(np.sqrt(np.mean(delta**2))),
                spread=float(np.std(pred)/max(np.std(y), 1e-12)))


def qualified(metrics):
    return (metrics.get("r2", 0) >= .8 and metrics.get("mae", 1) <= .08
            and .5 <= metrics.get("spread", 0) <= 1.5)


def require_quality(info, index):
    if not info or not qualified(info["comparison"][NAMES[index]]["validation"]):
        raise ValueError("模型未通过验证集质量检查，已停止遗传优化。请增加有效样本或重新训练。")


def train(context, root, config, dataset_id):
    from sklearn.ensemble import RandomForestRegressor
    from xgboost import XGBRegressor
    import joblib
    torch.set_num_threads(2)
    seed = config["random_seed"]
    epochs = config["max_epochs"]
    torch.manual_seed(seed)
    folder = Path(config["dataset_path"]).parent
    manifest = json.loads((folder / "manifest.json").read_text("utf8"))
    with (folder / "samples.jsonl").open(encoding="utf8") as f:
        rows = {r["sample_id"]: r for r in map(json.loads, f) if r["valid"]}
    split = [manifest[k+"_ids"] for k in ("train","validation","test")]
    ids = sum(split, [])
    if len(set(ids)) != len(ids) or set(ids) != set(rows) or min(map(len,split)) < 1:
        raise ValueError("数据集划分缺失、重复或不完整")
    x, y = [], []
    for sid in ids:
        row = rows[sid]
        f = row["feature_values"]
        x.append(features([f[k] for k in PATHS], f))
        y.append(row["target_values"][TARGET])
    x, y = np.asarray(x), np.asarray(y)
    if not np.isfinite(x).all() or not np.isfinite(y).all():
        raise ValueError("数据集包含非有限特征或标签")
    n, v = len(split[0]), len(split[1])
    val, test = slice(n,n+v), slice(n+v,None)
    mean, scale = x[:n].mean(0), x[:n].std(0)
    scale[scale < 1e-10] = 1
    x = ((x-mean)/scale).astype("float32")
    tx, ty = torch.from_numpy(x), torch.tensor(y,dtype=torch.float32)
    comparison, evaluation, history = {}, {}, []
    trees = {}
    for i, name in enumerate(NAMES):
        if context.cancellation.is_cancelled:
            raise RuntimeError("已取消训练")
        start = perf_counter()
        if not i:
            net = LensNet()
            opt = torch.optim.AdamW(net.parameters(), lr=.004, weight_decay=.0001)
            schedule = torch.optim.lr_scheduler.CosineAnnealingLR(opt, epochs, eta_min=.0002)
            best, best_epoch = math.inf, 0
            for epoch in range(1,epochs+1):
                if context.cancellation.is_cancelled:
                    raise RuntimeError("已取消训练")
                net.train()
                for batch in torch.randperm(n).split(64):
                    opt.zero_grad(set_to_none=True)
                    loss = (net(tx[batch])-ty[batch]).square().mean()
                    loss.backward()
                    nn.utils.clip_grad_norm_(net.parameters(), 2.)
                    opt.step()
                schedule.step()
                net.eval()
                with torch.no_grad():
                    score = float((net(tx[val])-ty[val]).square().mean())
                history.append(dict(epoch=epoch,validation_mse=score))
                context.progress.update(.8*epoch/epochs, "training.bilstm", epoch, epochs)
                if score < best:
                    best, best_epoch, weights = score, epoch, copy.deepcopy(net.state_dict())
                elif epoch-best_epoch >= 20:
                    break
            net.load_state_dict(weights)

            @torch.inference_mode()
            def predict(z):
                return net(torch.from_numpy(z)).numpy()
        else:
            model = (RandomForestRegressor(n_estimators=240, random_state=seed, n_jobs=2) if i==1
                     else XGBRegressor(n_estimators=300, max_depth=5, learning_rate=.05,
                                       random_state=seed, n_jobs=2, tree_method="hist"))
            model.fit(x[:n], y[:n])
            trees[name] = model
            predict = model.predict
        seconds = perf_counter()-start
        valid_pred = predict(x[val])
        durations = []
        for _ in range(11):
            tick = perf_counter()
            pred = predict(x[test])
            durations.append(perf_counter()-tick)
        evaluation[name] = pred.tolist()
        comparison[name] = dict(validation=stats(y[val],valid_pred), test=stats(y[test],pred),
                                fit_seconds=seconds, batch_ms=float(np.median(durations)*1000))
        context.progress.update(.8+i*.07, "training."+name)
    model_id = "bilstm-"+uuid4().hex[:12]
    dest = Path(root)/model_id
    dest.mkdir(parents=True)
    result = dict(model_id=model_id,dataset_id=dataset_id,canvas_version=2,
                  numeric_feature_names=FEATURES,target_names=[TARGET],
                  metrics={TARGET:comparison["BiLSTM"]["test"]}, comparison=comparison,
                  split_counts=dict(zip(("train","validation","test"),map(len,split))),
                  best_epoch=best_epoch,epochs_run=len(history),seed=seed,
                  allowed=[qualified(comparison[k]["validation"]) for k in NAMES])
    info = dict(result,mean=mean.tolist(),scale=scale.tolist(),history=history,
                evaluation=dict(ids=split[2],actual=y[test].tolist(),predictions=evaluation))
    torch.save(weights,dest/"lens.pt")
    joblib.dump(trees,dest/"trees.joblib")
    (dest/"manifest.json").write_text(json.dumps(info,allow_nan=False),encoding="utf8")
    (dest/"canvas_dataset.txt").write_text(dataset_id,encoding="utf8")
    return result


class Bundle:
    def __init__(self, folder, info, index=None):
        import joblib
        self.info = info
        self.index = index
        if index in (None,0):
            self.net = LensNet()
            self.net.load_state_dict(torch.load(folder/"lens.pt",map_location="cpu",weights_only=True))
            self.net.eval()
        if index != 0:
            self.trees = joblib.load(folder/"trees.joblib")

    @torch.inference_mode()
    def predict(self, project, vector):
        x = np.asarray(design(project,vector))
        z = ((x-self.info["mean"])/self.info["scale"]).astype("float32")[None,:]
        output = {}
        for i,name in enumerate(NAMES):
            if self.index is None or self.index == i:
                pred = self.net(torch.from_numpy(z)) if i==0 else self.trees[name].predict(z)
                output[name] = float(pred[0])
        return output
