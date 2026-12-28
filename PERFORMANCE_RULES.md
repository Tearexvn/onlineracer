# PERFORMANCE RULES — LOW-SPEC WEB 3D (BẮT BUỘC)

Dự án ưu tiên chạy mượt trên máy tính cấu hình yếu (GPU tích hợp) và điện thoại màn hình ngang:

1. **Đồ họa siêu nhẹ làm mặc định:**
   - `renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.0))`
   - `antialias: false`, `shadowMap.enabled = false`
   - Ưu tiên `MeshLambertMaterial` / `MeshBasicMaterial`; không dùng `MeshStandardMaterial`, `MeshPhysicalMaterial` hay post-processing.
   - Không dùng `backdrop-filter: blur(...)` (`backdrop-blur-*`) đè lên WebGL canvas đang chạy; dùng nền phẳng bán trong suốt `rgba(...)`.
2. **Tái sử dụng tài nguyên & giảm Draw Calls:**
   - Dùng chung `Geometry` & `Material` (cache theo loại/màu) và `InstancedMesh` cho vật thể lặp lại.
   - Không tạo `CanvasTexture`, `Geometry`, `Material` hay mesh mới trong lúc chạy đua.
3. **Giới hạn tầm nhìn & LOD / Culling:**
   - `camera.far` trong khoảng `160–220m` (hiện `200m`) kết hợp `THREE.Fog` đồng màu nền trời.
   - Ẩn đối tượng sau camera hoặc quá xa (`visible = false`), chỉ bật hiệu ứng trong suốt (vệt gió) ở cự ly gần.
4. **Tối ưu CPU, Vòng lặp game & DOM:**
   - Giới hạn `dt = Math.min(rawDt, 0.05)`.
   - Không cấp phát `new Vector3`, mảng hay `Set` mới mỗi khung hình; dùng biến tạm tái sử dụng.
   - Lọc theo lân cận dọc trục `distanceM` cho va chạm / khí động học (tránh duyệt `N × N`).
   - AI/Tâm lý tick `5–8 Hz`; HUD DOM chỉ cập nhật khi giá trị thực sự đổi (tối đa `8–10 Hz`).
5. **Dọn dẹp sạch & kiểm soát mở rộng:**
   - Luôn dọn sạch timer, listener và tài nguyên khi reset / chuyển màn hình.
   - Không tự ý nâng mức đồ họa mặc định khi thêm tính năng mới.
