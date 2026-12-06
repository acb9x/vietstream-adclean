# VietStream AdClean — Addon Phim Việt 100% Cloud (Cloudflare Workers)

Add-on Stremio/Nuvio **100% Cloud** (`v1.7.0`) tích hợp đa nguồn phim Việt & Hoạt Hình 3D 4K (**YanHH3D 4K**, **KKPhim**, **HHTQ.net 1080p**, **HHHTQ Archive MP4**, **Phim4K**) kèm bộ lọc xóa sạch **100% quảng cáo chèn trong playlist HLS (`.m3u8`)** chạy trên **Cloudflare Workers**:

- Hỗ trợ đầy đủ **`tt` (IMDb)**, **`tmdb:`** và **`kitsu:`**, khớp chuẩn phim bộ nhiều mùa (`Season 2, 3, 4+`) trực tiếp theo `tmdb.id + season` và `imdb.id`.
- Định tuyến thông minh theo thể loại (`Animation` gọi thêm 3 nguồn 3D; phim người đóng bỏ qua nguồn hoạt hình) + **Cloudflare Edge Cache & KV Cache** tăng tốc mở phim.
- Hỗ trợ **YanHH3D 4K & 1080p** (Thuyết Minh + Vietsub, tự gỡ fake-PNG header MPEG-TS + tập gộp), **HHTQ.net** (CDN riêng `kvp*.com` 1080p), và **HHHTQ.team** (`Archive.org` MP4 Full HD không bị chặn DNS).
- Xóa 100% khối quảng cáo toàn màn hình (`/v9/<hash>/segment_XXXX.ts`, `i999.ai`, `#EXT-X-DISCONTINUITY` + `#EXT-X-KEY:METHOD=NONE`).
- Tự động khôi phục các đoạn bị dán dòng chữ tài trợ (`convertv9/xxx.ts` -> `xxx.ts` gốc sạch, **không cắt mất thời lượng phim**).
- Tự động nối tập liên tiếp (`bingeGroup`) và hoạt động đồng bộ trên **Nuvio PC, Điện thoại & Google TV** (không cần bật PC).

## Link Manifest cài Addon Stremio/Nuvio (100% Cloud)

- **Nguồn phim Việt (Stream):**
```
https://vietstream-adclean.vietstream-adclean.workers.dev/manifest.json
```
- **Nuvio Catalog (Chuẩn Tập) — thay thế trực tiếp `catalog.nuvio.tv`, giữ nguyên 27 danh mục Trang chủ và tự vá lỗi `videos: []` cho phim bộ / hoạt hình 3D:**
```
https://vietstream-adclean.vietstream-adclean.workers.dev/nuvio-catalog/manifest.json
```

## Chạy test & Deploy lại Worker

```bash
npm test
cd worker && npx wrangler deploy
```
