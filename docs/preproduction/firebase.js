// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
import { getAnalytics } from "firebase/analytics";
// TODO: Add SDKs for Firebase products that you want to use
// https://firebase.google.com/docs/web/setup#available-libraries

// Your web app's Firebase configuration
// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyDT5X1YSkM-ulpvLA3q9_Qh_JDQV6yhsOM",
  authDomain: "uberfix-app.firebaseapp.com",
  projectId: "uberfix-app",
  storageBucket: "uberfix-app.firebasestorage.app",
  messagingSenderId: "265096283991",
  appId: "1:265096283991:web:47b2e3ffa294547920a012",
  measurementId: "G-5194TS09PY"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const analytics = getAnalytics(app);
