"""Optional double-precision reductions for isolated canvas dataset workers."""
from contextlib import contextmanager
import ctypes as ct
from functools import lru_cache
import math
import os
from pathlib import Path


@lru_cache(maxsize=1)
def library():
    try:
        dll = ct.CDLL(str(Path(__file__).resolve().parent / "native/build/canvas_fields.dll"))
        ptr = ct.c_void_p
        dll.canvas_power.argtypes = [ptr, ct.c_size_t]
        dll.canvas_power.restype = ct.c_double
        dll.canvas_rmse.argtypes = [ptr, ptr, ct.c_size_t]
        dll.canvas_rmse.restype = ct.c_double
        dll.canvas_overlap.argtypes = [ptr, ptr, ct.c_size_t, ct.POINTER(ct.c_double)]
        dll.canvas_overlap.restype = None
        return dll
    except (OSError, AttributeError):
        return None


def buffered_czt(base):
    """Keep the original chirps, transform length and double precision."""
    import numpy as np
    from scipy.fft import fft, ifft

    class BufferedCZT(base):
        def __call__(self, x, *, axis=-1):
            if (not isinstance(x, np.ndarray) or x.ndim != 2 or x.dtype != np.complex128
                    or x.shape[axis] != self.n or not all(hasattr(self, key) for key in
                    ("_nfft", "_Awk2", "_Fwk2", "_yidx", "_wk2"))):
                return super().__call__(x, axis=axis)
            data = x.swapaxes(axis, -1)
            # Only the private padded buffer may be overwritten, never the input or cached plan.
            buf = np.empty((data.shape[0], self._nfft), dtype=np.complex128)
            np.multiply(data, self._Awk2, out=buf[:, :self.n])
            buf[:, self.n:] = 0
            spectrum = fft(buf, overwrite_x=True, workers=1)
            spectrum *= self._Fwk2
            result = ifft(spectrum, overwrite_x=True, workers=1)
            return (result[:, self._yidx] * self._wk2).swapaxes(axis, -1)
    return BufferedCZT


@contextmanager
def field_kernels():
    """Install only inside a dedicated job process. Restore after the pool joins."""
    dll = library() if os.getenv("CANVAS_FIELDS", "1") != "0" else None
    if dll is None:
        yield False
        return
    import numpy as np
    from optical_core.physics.wave.solvers import advanced_propagation as wave
    from optical_core.physics.hybrid.solvers import cartesian_pupil_propagation as pupil
    from optical_core.physics.hybrid.solvers import fiber_coupling as fiber
    from optical_core.physics.hybrid.operators.overlap_decomposition import OverlapDecomposition

    originals = wave._field_power, pupil._intensity_rmse, fiber.decompose_scalar_overlap, pupil._complex_overlap

    def compatible(a):
        return (isinstance(a, np.ndarray) and a.dtype == np.complex128 and a.size > 0
                and (a.flags.c_contiguous or a.flags.f_contiguous) and a.flags.aligned)

    def align(a, b):
        # CZT returns column-major fields, while receiver modes are usually
        # row-major. Preserve pixel correspondence even on square grids.
        return np.ascontiguousarray(b) if a.flags.c_contiguous else np.asfortranarray(b)

    def power(values, dx_mm, dy_mm):
        a = values
        if compatible(a):
            return dll.canvas_power(a.ctypes.data, a.size) * abs(float(dx_mm) * float(dy_mm))
        return originals[0](a, dx_mm, dy_mm)

    def rmse(a, b):
        if compatible(a) and compatible(b) and a.shape == b.shape:
            b = align(a, b)
            return dll.canvas_rmse(a.ctypes.data, b.ctypes.data, a.size)
        return originals[1](a, b)

    def integrate(a, b):
        b = align(a, b)
        sums = (ct.c_double * 5)()
        dll.canvas_overlap(a.ctypes.data, b.ctypes.data, a.size, sums)
        return sums

    def convergence_overlap(a, b):
        if compatible(a) and compatible(b) and a.shape == b.shape:
            pa, pb, real, imag, _ = integrate(a, b)
            denom = math.sqrt(pa * pb)
            if math.isfinite(denom) and denom > 0:
                return math.hypot(real, imag) / denom
        return originals[3](a, b)

    def overlap(field, mode):
        a, b = field.values, mode.values
        if not (compatible(a) and compatible(b) and a.shape == b.shape
                and np.array_equal(field.grid.x_mm, mode.grid.x_mm)
                and np.array_equal(field.grid.y_mm, mode.grid.y_mm)):
            return originals[2](field, mode)
        sums = integrate(a, b)
        area = abs(float(field.grid.dx_mm) * float(field.grid.dy_mm))
        pa, pb, real, imag, amp = (v * area for v in sums)
        denom = pa * pb
        if not math.isfinite(denom) or denom <= 0 or not all(map(math.isfinite, sums)):
            return originals[2](field, mode)
        z = complex(real, imag) / math.sqrt(denom)
        efficiency = abs(z)**2
        intensity = min(1.0, amp * amp / denom)
        phase = min(1.0, efficiency / intensity) if intensity > 1e-30 else 0.0
        return OverlapDecomposition(z, efficiency, intensity, phase, pa, pb)

    wave._field_power, pupil._intensity_rmse, fiber.decompose_scalar_overlap = power, rmse, overlap
    pupil._complex_overlap = convergence_overlap
    original_czt = wave.CZT
    wave.clear_czt_plan_cache()
    wave.CZT = buffered_czt(original_czt)
    try:
        yield True
    finally:
        wave.CZT = original_czt
        wave.clear_czt_plan_cache()
        wave._field_power, pupil._intensity_rmse, fiber.decompose_scalar_overlap, pupil._complex_overlap = originals
