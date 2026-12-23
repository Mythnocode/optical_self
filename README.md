**[下载 OML-Canva v1.0 免安装 EXE（Windows x64，约 313 MB）](https://github.com/Mythnocode/optical_self/releases/download/v1.0/OpticalCanvas-CPP-x64.exe)** · [版本说明与 SHA-256 校验值](https://github.com/Mythnocode/optical_self/releases/tag/v1.0)

# OML-Canva 光学仿真无限画布

OML-Canva 把光学系统、仿真、参数扫描和机器学习模型放在同一张画布上。连接节点就能建立实验流程，复制分支可以保留原方案，方便并排比较光路、点列图和耦合效率。

v1.0 以 **780 nm 四透镜耦合系统**为模板。画布上可直接调整第二片透镜（L2）的前表面半径，范围为 3.5–5 mm。模型实验可以同时研究四片透镜的 8 个设计变量。当前版本暂不支持自由搭建任意镜组。

## 启动免安装版

1. 下载页面顶部的 `OpticalCanvas-CPP-x64.exe`，双击运行。建议使用 Windows 10/11 x64，系统盘预留至少 2 GB 空间。程序内置 Python、C++ 追迹内核和 CPU 版机器学习依赖。
2. 首次启动会解压运行环境。服务就绪后默认浏览器会自动打开画布。若未弹出，点击启动器里的「打开画布」，或访问 [本机画布](http://127.0.0.1:8017/canvas/)。
3. 计算时可以最小化启动器。任务完成后，点击「停止并退出」关闭本地服务。只关浏览器标签页会保留后台服务。

> v1.0 的 EXE 尚未进行数字签名。可在 [GitHub Release](https://github.com/Mythnocode/optical_self/releases/tag/v1.0) 查看文件校验值。只需下载 EXE，无需下载源码包。

## 第一次实验：比较两种 L2 半径

1. **运行基准方案。** 选中默认光学系统，点击「运行」。查看光路、点列图和耦合效率，记下当前 L2 半径与结果。
2. **扫描半径。** 在右侧「光学扫描」中设置扫描范围，例如 3.8–4.4 mm、7 个采样点，点击「扫描 L2」。
3. **验证峰值。** 点击「添加峰值验证分支」，运行新建的光路仿真节点。新分支使用扫描中耦合效率最高的采样点，原系统保持不变。
4. **对比结果。** 对照两个分支的「耦合效率」，不要与「总耦合效率」混用。要进一步定位峰值，可以缩小扫描区间并增加采样点。采样点中的最高值不保证是整个区间的最优值。

## 主要功能

| 想做什么 | 在画布上如何操作 |
| --- | --- |
| 比较多个方案 | 点击「复制分支」，分别修改参数。选择「运行全部光学系统」可依次运行各系统的光学分支。 |
| 自定义计算流程 | 从节点输出圆点拖到下游输入，双击连线断开。运行结果节点时，画布会按需补算上游任务。 |
| 训练和预测 | 在「模型实验」中点击「运行预测」，依次生成数据集、训练随机森林和 XGBoost、预测耦合效率。修改「预测 L2」可复用已训练的模型。 |
| 分析变量影响 | 在「优化验证」中运行 SHAP，查看各变量对模型预测的平均绝对贡献。排名反映影响大小，不能直接判断应增大还是减小参数。 |
| 验证优化候选 | 点击「＋ 验证分支」和「仿真验证」。优化器用模型筛选候选，再将候选参数交给光学引擎独立仿真。以仿真结果为准。 |
| 整理与导出 | 按住空格拖动画布，按 Alt 暂停吸附。框选多个节点可以对齐、组合或合并导出 PNG。 |

新画布已带有模型分支。如果当前系统还没有模型分支，在「模型实验」中点击「＋ 模型分支」。模型训练默认生成 160 条有效样本，首次尝试可先用 50 条跑通流程。更多参数和连接规则见[画布操作指南](frontend_canvas/README.md)。

## 数据保存与故障排查

- **画布布局**保存在当前浏览器中。请用同一浏览器和地址重新打开，避免多个标签页同时编辑。复制 EXE 不会迁移布局。
- **免安装版任务、数据集和模型**保存在 `%LOCALAPPDATA%\OpticalCanvas\user_data\canvas-native`。仿真与训练会额外占用磁盘空间。
- **无法启动**时，检查本机 8017 端口是否已被占用，查看 `%LOCALAPPDATA%\OpticalCanvas\server.log`。服务仅监听本机回环地址。
- **确认加速方式**时，查看仿真结果的 `metadata.trace_backends`。其中的 `cpp_native` 表示该次追迹使用了 C++ 内核。部分光学配置可能回退到 Python。

## 从源码运行

在 Windows 上安装 Python 3.12 x64，在仓库根目录打开 PowerShell，执行以下命令。首次安装依赖需要联网。

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements/requirements.txt
.\start_canvas.cmd
```

默认访问 [普通版画布](http://127.0.0.1:8016/canvas/)，按 Ctrl+C 停止服务。源码仓库不含本地加速副本。按[加速后端导入说明](frontend_canvas/README.md#本地-c-加速后端)准备好 `.canvas-runtime` 后，启动器会改用 8017 端口。两个端口各自保存画布和任务记录。

### 测试与打包

- 安装 Node.js 22 或更新版本后，运行 `npm test` 检查画布逻辑。日常运行画布无需 Node.js。
- 在虚拟环境中安装 pytest 后，运行 `.\.venv\Scripts\python.exe -m pytest -q` 检查后端。
- 执行 `python package_canvas.py` 生成普通源码包，添加 `--native` 可包含已导入的加速后端。两种源码包都需要另装 Python。
- 生成 Windows 单文件 EXE 需要专用的 Python 3.12 x64 虚拟环境、`.canvas-runtime`、Visual Studio 的 VC143 x64 CRT 和 .NET Framework 编译器。运行 `.\.venv\Scripts\python.exe build_portable.py`，产物位于 `dist\OpticalCanvas-CPP-x64.exe`。
