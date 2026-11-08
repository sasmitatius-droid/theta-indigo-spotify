// Cloudflare Workers workerd isolate polyfill for Firebase Auth SDK v10+
if (typeof globalThis !== 'undefined' && typeof (globalThis as any).WeakRef === 'undefined') {
  (globalThis as any).WeakRef = class {
    private target: any;
    constructor(target: any) {
      this.target = target;
    }
    deref() {
      return this.target;
    }
  };
}

import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;

function getFirebaseApp(): FirebaseApp {
  if (!appInstance) {
    appInstance = !getApps().length ? initializeApp(firebaseConfig) : getApp();
  }
  return appInstance;
}

export function getClientAuth(): Auth {
  if (!authInstance) {
    authInstance = getAuth(getFirebaseApp());
  }
  return authInstance;
}

export function getClientDb(): Firestore {
  if (!dbInstance) {
    dbInstance = getFirestore(getFirebaseApp());
  }
  return dbInstance;
}

// SSR-Safe Lazy Proxies: Prevents Firebase initialization crashes during SSR on Edge/Cloudflare Workers
export const auth: Auth = new Proxy({} as Auth, {
  get(_target, prop) {
    const inst = getClientAuth() as any;
    const val = inst[prop];
    return typeof val === 'function' ? val.bind(inst) : val;
  },
});

export const db: Firestore = new Proxy({} as Firestore, {
  get(_target, prop) {
    const inst = getClientDb() as any;
    const val = inst[prop];
    return typeof val === 'function' ? val.bind(inst) : val;
  },
});
