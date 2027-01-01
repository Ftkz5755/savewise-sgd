export const FIREBASE_CONFIG = {
  apiKey: "paste-your-firebase-apiKey",
  authDomain: "paste-your-project.firebaseapp.com",
  projectId: "paste-your-projectId",
  storageBucket: "paste-your-bucket",
  messagingSenderId: "paste-your-senderId",
  appId: "paste-your-appId"
};

export const GEMINI_API_KEY = "paste-your-gemini-api-key";

// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
import { getAnalytics } from "firebase/analytics";
// TODO: Add SDKs for Firebase products that you want to use
// https://firebase.google.com/docs/web/setup#available-libraries

// Your web app's Firebase configuration
// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyAHxKhQ0gArUAmolworO6amYp_P1NW9lYU",
  authDomain: "savewise-5ec50.firebaseapp.com",
  projectId: "savewise-5ec50",
  storageBucket: "savewise-5ec50.firebasestorage.app",
  messagingSenderId: "990989748225",
  appId: "1:990989748225:web:72b9c993af2c4d28335800",
  measurementId: "G-22CWJGR832"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const analytics = getAnalytics(app);
