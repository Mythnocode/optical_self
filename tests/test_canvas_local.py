from canvas_local import build_command


def test_cuda_command_uses_gpu_and_flash_attention():
    args = build_command("llama/llama-server.exe", "models/test.gguf", cuda=True)
    assert "-ngl" in args and args[args.index("-ngl") + 1] == "99"
    assert "--device" in args and args[args.index("--device") + 1] == "CUDA0"
    assert "-fa" in args and "--alias" in args


def test_cpu_fallback_omits_cuda_device():
    args = build_command("llama/llama-server.exe", "models/test.gguf", cuda=False)
    assert args[args.index("-ngl") + 1] == "0"
    assert "--device" not in args and "-fa" not in args
