// Interleaved complex128 arrays. No fast-math or float downcasts.
// Block sums keep rounding error bounded without allocating full intensity maps.
#include <algorithm>
#include <cmath>
#include <cstddef>
#ifdef _WIN32
#define EXPORT extern "C" __declspec(dllexport)
#else
#define EXPORT extern "C"
#endif

static inline double norm2(const double* a, size_t i) {
    return a[2*i]*a[2*i] + a[2*i+1]*a[2*i+1];
}

EXPORT double canvas_power(const double* a, size_t n) {
    long double sum = 0;
    for (size_t k=0; k<n; k+=64) {
        double block=0;
        for (size_t i=k; i<std::min(n,k+64); ++i) block+=norm2(a,i);
        sum+=block;
    }
    return static_cast<double>(sum);
}

EXPORT double canvas_rmse(const double* a, const double* b, size_t n) {
    double pa=1e-30, pb=1e-30;
    for (size_t i=0; i<n; ++i) {
        pa=std::max(pa,norm2(a,i));
        pb=std::max(pb,norm2(b,i));
    }
    long double sum=0;
    for (size_t k=0; k<n; k+=64) {
        double block=0;
        for (size_t i=k; i<std::min(n,k+64); ++i) {
            const double d=norm2(a,i)/pa-norm2(b,i)/pb;
            block+=d*d;
        }
        sum+=block;
    }
    return std::sqrt(static_cast<double>(sum/n));
}

EXPORT void canvas_overlap(const double* a, const double* b, size_t n, double* out) {
    long double total[5]={};
    for (size_t k=0; k<n; k+=64) {
        double block[5]={};
        for (size_t i=k; i<std::min(n,k+64); ++i) {
            const double aa=norm2(a,i), bb=norm2(b,i);
            block[0]+=aa;
            block[1]+=bb;
            block[2]+=a[2*i]*b[2*i]+a[2*i+1]*b[2*i+1];
            block[3]+=a[2*i+1]*b[2*i]-a[2*i]*b[2*i+1];
            block[4]+=std::sqrt(aa)*std::sqrt(bb);
        }
        for (int j=0; j<5; ++j) total[j]+=block[j];
    }
    for (int j=0; j<5; ++j) out[j]=static_cast<double>(total[j]);
}
