# Optical ML 无限画布

在 Windows 上双击 `start_canvas.cmd`，等终端显示 Canvas 地址后用浏览器打开。加速版使用 http://127.0.0.1:8017/canvas/ ，普通版使用 http://127.0.0.1:8016/canvas/ 。按 Ctrl+C 停止服务。

## 在新电脑上运行

源码包需要 Python 3.12 x64。解压到可写目录，在该目录的 PowerShell 中执行下面的命令。首次安装需要联网。

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements/requirements.txt
.\start_canvas.cmd
```

操作说明见 [画布使用指南](frontend_canvas/README.md)。任务和模型写入 user_data，画布布局由当前浏览器保存。请勿将个人任务目录加入分发包。

## 从开发仓库打包

执行 `python package_canvas.py` 生成普通版。已有独立的 .canvas-runtime 时，执行 `python package_canvas.py --native` 可校验并包含本机 Windows 加速后端。输出位于 dist。两种包均不包含 Python 解释器、虚拟环境或个人任务。

## Windows 单文件版

只需复制 `dist\OpticalCanvas-CPP-x64.exe`。双击后首次运行会解压内置环境，服务就绪后自动打开默认浏览器。浏览器没有弹出时可点击“打开画布”，或访问 http://127.0.0.1:8017/canvas/ 。启动器可最小化，计算完成后点击“停止并退出”。

建议 Windows 10/11 x64，在系统盘预留至少 2 GB 空间，另为训练和仿真数据留出空间。程序使用 Windows 自带的 .NET Framework 图形界面，内置 Python 3.12 和 CPU 版机器学习依赖。启动日志位于 `%LOCALAPPDATA%\OpticalCanvas\server.log`，任务和模型保存在该目录的 `user_data` 下。浏览器内保存的画布布局不会随 EXE 迁移。

开发者重新打包时，在 Windows x64 下准备 Python 3.12 项目虚拟环境、.canvas-runtime、Visual Studio 的 VC143 x64 CRT 及 .NET Framework 编译器。执行 `.\.venv\Scripts\python.exe build_portable.py`，运行时会包含该虚拟环境中的依赖，建议使用干净的专用环境。
