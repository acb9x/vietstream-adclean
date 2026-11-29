# VietStream AdClean (Cloudflare Workers + Nuvio Plugin)

Bộ lọc xóa sạch **100% quảng cáo chèn trong playlist HLS (`.m3u8`)** của các nguồn phim Việt (KKPhim, OPhim, NguonC, Tophim, Phim4K, VnStream) chạy trên **Cloudflare Workers**:

- Xóa 100% khối quảng cáo toàn màn hình (`/v9/<hash>/segment_XXXX.ts`, `i999.ai`, `#EXT-X-DISCONTINUITY` + `#EXT-X-KEY:METHOD=NONE`).
- Tự động khôi phục các đoạn bị dán dòng chữ tài trợ (`convertv9/xxx.ts` -> `xxx.ts` gốc sạch, **không cắt mất thời lượng phim**).
- Chỉ lọc file text `.m3u8` (~15 KB); **100% dữ liệu video `.ts` tải trực tiếp từ CDN gốc** ở tốc độ tối đa.
- Hoạt động đồng bộ trên **Nuvio PC, Google TV, Android TV, Điện thoại**.

## Link Manifest cài plugin Nuvio

```
https://raw.githubusercontent.com/acb9x/vietstream-adclean/main/nuvio-plugin/manifest.json
```

## Chạy test & Deploy lại Worker

```bash
npm test
npx wrangler deploy
```
