/**
 * auth.js | v1.0.1 | Authentication & Authorization for Armstrong Capital Dashboard
 */

(function() {
    'use strict';

    const AUTH_KEY = 'armstrong_auth_session';
    const SESSION_TIMEOUT = 30 * 60 * 1000; // 30 minutes in milliseconds

    const USERS = {
        'armstrongetf': { salt: '5dcf9e888db68677789172399ee946f7', hash: '21f131aeea28445841d9df9b6f3f508f7bc72bfb9a02f3a91760ac4846aa75c5', role: 'editor', name: 'Armstrong Capital' }
    };

    // Passwords are never stored here: each user has a random salt and the PBKDF2-SHA256
    // fingerprint of the password. Login recomputes the fingerprint in the browser and compares.
    const PBKDF2_ITERATIONS = 150000;

    function hexToBytes(hex) {
        const out = new Uint8Array(hex.length / 2);
        for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
        return out;
    }
    function bytesToHex(buf) {
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    async function fingerprint(password, saltHex) {
        const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits(
            { name: 'PBKDF2', hash: 'SHA-256', salt: hexToBytes(saltHex), iterations: PBKDF2_ITERATIONS }, key, 256);
        return bytesToHex(bits);
    }

    window.Auth = {
        // Returns a Promise of { success, role } or { success: false, message }.
        login: async function(userId, password) {
            const fail = { success: false, message: 'Invalid User ID or Password' };
            const user = USERS[String(userId || '').toLowerCase()];
            if (!user || !password) return fail;
            if (!window.crypto || !crypto.subtle) {
                return { success: false, message: 'This browser cannot verify the password securely. Please use an up-to-date browser.' };
            }
            let fp;
            try { fp = await fingerprint(password, user.salt); } catch (e) { return fail; }
            if (fp !== user.hash) return fail;
            const session = {
                userId: userId,
                role: user.role,
                name: user.name,
                timestamp: Date.now()
            };
            localStorage.setItem(AUTH_KEY, JSON.stringify(session));
            return { success: true, role: user.role };
        },

        logout: function() {
            localStorage.removeItem(AUTH_KEY);
            window.location.href = 'login.html';
        },

        getSession: function() {
            const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
            let sessionData = localStorage.getItem(AUTH_KEY);
            if (!sessionData && isLocal) {
                const mockSession = {
                    userId: 'armstrongetf',
                    role: 'editor',
                    name: 'Armstrong Capital (Local)',
                    timestamp: Date.now()
                };
                localStorage.setItem(AUTH_KEY, JSON.stringify(mockSession));
                sessionData = localStorage.getItem(AUTH_KEY);
            }
            if (!sessionData) return null;
            
            const session = JSON.parse(sessionData);
            const now = Date.now();
            
            // Check if session has expired (30 minutes)
            if (now - session.timestamp > SESSION_TIMEOUT) {
                if (isLocal) {
                    // Update timestamp on localhost instead of logging out
                    session.timestamp = now;
                    localStorage.setItem(AUTH_KEY, JSON.stringify(session));
                    return session;
                }
                console.log("Session expired. Logging out...");
                this.logout();
                return null;
            }
            
            return session;
        },

        isLoggedIn: function() {
            return this.getSession() !== null;
        },

        checkAccess: function() {
            const isLoginPage = window.location.pathname.includes('login.html');
            const session = this.getSession();

            if (!session && !isLoginPage) {
                window.location.href = 'login.html';
            } else if (session && isLoginPage) {
                // If already logged in and on login page, go to dashboard
                window.location.href = 'index.html';
            }
        },

        isEditor: function() {
            const sess = this.getSession();
            return sess && sess.role === 'editor';
        }
    };

    // Auto-check on script load
    Auth.checkAccess();

    // Check expiration every minute while on the page
    setInterval(() => {
        Auth.getSession();
    }, 60000);

})();
