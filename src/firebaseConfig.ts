/**
 * Cấu hình Firebase Realtime Database.
 * Để bật chế độ đua Online đồng bộ nhiều người chơi thật & lưu Bảng xếp hạng chung:
 * 1. Tạo dự án trên https://console.firebase.google.com/
 * 2. Bật Realtime Database (chế độ test hoặc thiết lập rules phù hợp).
 * 3. Điền thông số ứng dụng Web vào đối tượng `firebaseConfig` bên dưới.
 *
 * Nếu để trống (mặc định), trò chơi tự động chạy chế độ Offline/AI Fallback
 * với 14 VĐV AI ngay lập tức mà không phát sinh lỗi.
 */
export interface FirebaseAppConfig {
  apiKey: string;
  authDomain: string;
  databaseURL: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

export const firebaseConfig: FirebaseAppConfig = {
  apiKey: '',
  authDomain: '',
  databaseURL: '',
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
};

export function isFirebaseConfigured(): boolean {
  return Boolean(
    firebaseConfig.apiKey.trim() &&
      firebaseConfig.databaseURL.trim() &&
      firebaseConfig.projectId.trim()
  );
}
