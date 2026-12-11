import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import { getDatabase, onValue, ref } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-database.js';

const config = {
    apiKey: 'AIzaSyC011yT8CHkS_BQ_tua2rYfwW86cFc-4oI',
    authDomain: 'cost-calculator-app-ca65c.firebaseapp.com',
    databaseURL: 'https://cost-calculator-app-ca65c-default-rtdb.asia-southeast1.firebasedatabase.app',
    projectId: 'cost-calculator-app-ca65c',
    appId: '1:992180494210:web:06f8619b8ddf1a6ef0b99b'
};

export function connectInventory({ apply, clear, status }) {
    const app = initializeApp(config, 'legacy-inventory');
    const auth = getAuth(app);
    const latest = ref(getDatabase(app), 'inventory/latest');
    const syncButton = document.getElementById('inventory-sync');
    const logoutButton = document.getElementById('inventory-logout');
    let unsubscribe;
    let activeUid;
    let request = 0;

    function stop() {
        request++;
        unsubscribe?.();
        unsubscribe = undefined;
    }

    function clearInventory() {
        stop();
        clear();
        status('ล้างสต๊อกแล้ว กดซิงก์เพื่อโหลดใหม่');
    }

    function subscribe(uid) {
        stop();
        const currentRequest = request;
        const isCurrent = () => request === currentRequest && auth.currentUser?.uid === uid;
        status('กำลังโหลดสต๊อก...');
        unsubscribe = onValue(latest, snapshot => {
            if (!isCurrent()) return;
            const record = snapshot.val();
            const date = new Date(record?.exportedAt);
            try {
                if (typeof record?.csv !== 'string' || !record.csv.trim() || !Number.isFinite(date.getTime())) {
                    throw new Error('Invalid inventory snapshot');
                }
                const count = apply(record.csv, date);
                status(`โหลดแล้ว ${count.toLocaleString('th-TH')} รายการ • ส่งออก ${date.toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' })}`);
            } catch {
                clear();
                status('ข้อมูลสต๊อกไม่พร้อมใช้งาน');
            }
        }, error => {
            if (!isCurrent()) return;
            stop();
            clear();
            status(/permission[_ -]denied/i.test(error.code || error.message)
                ? 'บัญชีนี้ไม่มีสิทธิ์อ่านสต๊อก'
                : 'โหลดสต๊อกไม่สำเร็จ กดซิงก์เพื่อลองอีกครั้ง');
        });
    }

    syncButton.addEventListener('click', async () => {
        if (auth.currentUser) {
            subscribe(auth.currentUser.uid);
            return;
        }
        syncButton.disabled = true;
        try {
            await signInWithPopup(auth, new GoogleAuthProvider());
        } catch {
            status('เข้าสู่ระบบคลังสินค้าไม่สำเร็จ กดซิงก์เพื่อลองอีกครั้ง');
        } finally {
            syncButton.disabled = false;
        }
    });
    logoutButton.addEventListener('click', async () => {
        try {
            await signOut(auth);
        } catch {
            status('ออกจากระบบคลังสินค้าไม่สำเร็จ');
        }
    });
    document.getElementById('inventory-clear').addEventListener('click', clearInventory);
    onAuthStateChanged(auth, user => {
        stop();
        clear();
        const uid = user?.uid;
        if (activeUid && activeUid !== uid) {
            window.location.reload();
            return;
        }
        activeUid = uid;
        syncButton.disabled = false;
        logoutButton.hidden = !uid;
        if (uid) subscribe(uid);
        else status('กดซิงก์สต๊อกเพื่อเข้าสู่ระบบด้วย Google');
    });
}
