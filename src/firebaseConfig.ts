/**
 * Cấu hình Firebase Realtime Database (project: onlinerunner-cd73b, asia-southeast1).
 * Nếu mất mạng hoặc Firebase gặp sự cố, game tự động fallback sang chế độ Offline/AI
 * mà không ảnh hưởng đến trải nghiệm đua 5km.
 */
export interface FirebaseAppConfig {
  apiKey: string;
  authDomain: string;
  databaseURL: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
}

export const firebaseConfig: FirebaseAppConfig = {
  apiKey: 'AIzaSyCE9EOYPlHOkeXj0KYG1hQSDkYHV5c4Xjw',
  authDomain: 'onlinerunner-cd73b.firebaseapp.com',
  databaseURL: 'https://onlinerunner-cd73b-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'onlinerunner-cd73b',
  storageBucket: 'onlinerunner-cd73b.firebasestorage.app',
  messagingSenderId: '256399905832',
  appId: '1:256399905832:web:73ae24eb26ada5ec8b911d',
  measurementId: 'G-GR1574Y44Q',
};

export function isFirebaseConfigured(): boolean {
  return Boolean(
    firebaseConfig.apiKey.trim() &&
      firebaseConfig.databaseURL.trim() &&
      firebaseConfig.projectId.trim()
  );
}
