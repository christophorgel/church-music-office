<?php
/**
 * reset-password.php
 * 
 * Frontend-Seite für Passwort-Reset
 * User landet hier nach Klick auf Link in E-Mail
 * 
 * URL: /reset-password.php?token=abc123...
 */
header('Content-Type: text/html; charset=UTF-8');
require_once __DIR__ . '/api/env-loader.php';
$CHURCH = htmlspecialchars(church_identity()['name'], ENT_QUOTES);

$token = $_GET['token'] ?? '';
// m=1: die Anfrage kam aus der Handy-App (/mobile/), dorthin führen die „Back to Login“-Links zurück
$loginUrl = !empty($_GET['m']) ? '/mobile/' : '/';
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="theme-color" content="#1e40af">
    <title>Reset Password - <?= $CHURCH ?></title>
    
    <!-- Main CSS -->
    <link rel="stylesheet" href="/styles/main.css">
    <link rel="stylesheet" href="/styles/theme.css">  <!-- Marken-Token (--brand-*), seit 21.09.2026 in main.css genutzt -->
    
    <!-- Favicon -->
    <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>⛪</text></svg>">
    
    <style>
        .reset-page {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            background: linear-gradient(135deg, #f8fafc 0%, #e2e8f0 100%);
            padding: 20px;
        }
        
        .reset-card {
            background: white;
            border-radius: 16px;
            box-shadow: 0 10px 40px rgba(0,0,0,0.1);
            padding: 40px;
            width: 100%;
            max-width: 420px;
        }
        
        .reset-header {
            text-align: center;
            margin-bottom: 32px;
        }
        
        .reset-header .icon {
            font-size: 48px;
            margin-bottom: 16px;
        }
        
        .reset-header h1 {
            font-size: 24px;
            font-weight: 700;
            color: #1e3a5f;
            margin: 0 0 8px 0;
        }
        
        .reset-header p {
            color: #64748b;
            font-size: 14px;
            margin: 0;
        }
        
        .reset-header .username {
            font-weight: 600;
            color: #1e40af;
        }
        
        .form-group {
            margin-bottom: 20px;
        }
        
        .form-group label {
            display: block;
            font-size: 14px;
            font-weight: 500;
            color: #475569;
            margin-bottom: 6px;
        }
        
        .form-group input {
            width: 100%;
            padding: 12px 16px;
            border: 1px solid #d1d5db;
            border-radius: 8px;
            font-size: 15px;
            color: #1e293b;
            transition: all 0.15s;
            box-sizing: border-box;
        }
        
        .form-group input:focus {
            outline: none;
            border-color: #3b82f6;
            box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1);
        }
        
        .password-strength {
            margin-top: 8px;
            height: 4px;
            background: #e2e8f0;
            border-radius: 2px;
            overflow: hidden;
        }
        
        .password-strength .bar {
            height: 100%;
            width: 0%;
            transition: all 0.3s;
            border-radius: 2px;
        }
        
        .password-strength.weak .bar { width: 33%; background: #ef4444; }
        .password-strength.medium .bar { width: 66%; background: #f59e0b; }
        .password-strength.strong .bar { width: 100%; background: #10b981; }
        
        .password-hint {
            font-size: 12px;
            color: #64748b;
            margin-top: 6px;
        }
        
        .btn {
            width: 100%;
            padding: 14px 20px;
            border: none;
            border-radius: 8px;
            font-size: 15px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.15s;
        }
        
        .btn-primary {
            background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%);
            color: white;
        }
        
        .btn-primary:hover:not(:disabled) {
            background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%);
            transform: translateY(-1px);
            box-shadow: 0 4px 12px rgba(59, 130, 246, 0.3);
        }
        
        .btn-primary:disabled {
            opacity: 0.6;
            cursor: not-allowed;
        }
        
        .btn-link {
            display: block;
            text-align: center;
            margin-top: 20px;
            color: #3b82f6;
            text-decoration: none;
            font-size: 14px;
        }
        
        .btn-link:hover {
            text-decoration: underline;
        }
        
        .alert {
            padding: 12px 16px;
            border-radius: 8px;
            font-size: 14px;
            margin-bottom: 20px;
        }
        
        .alert-error {
            background: #fef2f2;
            border: 1px solid #fecaca;
            color: #dc2626;
        }
        
        .alert-success {
            background: #f0fdf4;
            border: 1px solid #bbf7d0;
            color: #16a34a;
        }
        
        .alert-info {
            background: #eff6ff;
            border: 1px solid #bfdbfe;
            color: #2563eb;
        }
        
        /* Loading State */
        .loading-state {
            text-align: center;
            padding: 40px 20px;
        }
        
        .loading-spinner {
            width: 40px;
            height: 40px;
            border: 3px solid #e2e8f0;
            border-top-color: #3b82f6;
            border-radius: 50%;
            animation: spin 0.8s linear infinite;
            margin: 0 auto 16px;
        }
        
        @keyframes spin {
            to { transform: rotate(360deg); }
        }
        
        /* Success State */
        .success-state {
            text-align: center;
        }
        
        .success-icon {
            font-size: 64px;
            margin-bottom: 16px;
        }
        
        /* Error State */
        .error-state {
            text-align: center;
        }
        
        .error-icon {
            font-size: 64px;
            margin-bottom: 16px;
        }
        
        /* Hide states by default */
        #loading-state,
        #error-state,
        #success-state,
        #form-state {
            display: none;
        }
    </style>
</head>
<body>
    <div class="reset-page">
        <div class="reset-card">
            
            <!-- Loading State -->
            <div id="loading-state" class="loading-state">
                <div class="loading-spinner"></div>
                <p>Validating reset link...</p>
            </div>
            
            <!-- Error State (invalid/expired token) -->
            <div id="error-state" class="error-state">
                <div class="error-icon">❌</div>
                <h2 style="color: #dc2626; margin: 0 0 12px 0;">Invalid Link</h2>
                <p style="color: #64748b; margin: 0 0 24px 0;" id="error-message">
                    This password reset link is invalid or has expired.
                </p>
                <a href="<?= $loginUrl ?>" class="btn btn-primary" style="display: inline-block; width: auto; padding: 12px 24px;">
                    Back to Login
                </a>
            </div>
            
            <!-- Success State -->
            <div id="success-state" class="success-state">
                <div class="success-icon">✅</div>
                <h2 style="color: #16a34a; margin: 0 0 12px 0;">Password Reset!</h2>
                <p style="color: #64748b; margin: 0 0 24px 0;">
                    Your password has been changed successfully.<br>
                    You can now log in with your new password.
                </p>
                <a href="<?= $loginUrl ?>" class="btn btn-primary" style="display: inline-block; width: auto; padding: 12px 24px;">
                    Go to Login
                </a>
            </div>
            
            <!-- Form State -->
            <div id="form-state">
                <div class="reset-header">
                    <div class="icon">🔐</div>
                    <h1>Reset Password</h1>
                    <p>Hello <span class="username" id="display-name">User</span>, enter your new password below.</p>
                </div>
                
                <div id="form-error" class="alert alert-error" style="display: none;"></div>
                
                <form id="reset-form">
                    <input type="hidden" id="token" value="<?php echo htmlspecialchars($token); ?>">
                    
                    <div class="form-group">
                        <label for="password">New Password</label>
                        <input 
                            type="password" 
                            id="password" 
                            placeholder="Enter new password"
                            required
                            minlength="<?= PASSWORD_MIN_LENGTH ?>"
                            autofocus
                        >
                        <div class="password-strength" id="password-strength">
                            <div class="bar"></div>
                        </div>
                        <p class="password-hint">At least <?= PASSWORD_MIN_LENGTH ?> characters</p>
                    </div>
                    
                    <div class="form-group">
                        <label for="password-confirm">Confirm Password</label>
                        <input 
                            type="password" 
                            id="password-confirm" 
                            placeholder="Confirm new password"
                            required
                            minlength="<?= PASSWORD_MIN_LENGTH ?>"
                        >
                    </div>
                    
                    <button type="submit" class="btn btn-primary" id="submit-btn">
                        Reset Password
                    </button>
                </form>
                
                <a href="<?= $loginUrl ?>" class="btn-link">← Back to Login</a>
            </div>
            
        </div>
    </div>
    
    <script type="module">
        /* The same check the profile dialog runs. sw.js serves scripts cache-first, so the address
           carries the file's change time. */
        import { checkNewPassword } from '/src/core/password-check.js?v=<?= (int)@filemtime(__DIR__ . '/src/core/password-check.js') ?>';

        // State elements
        const loadingState = document.getElementById('loading-state');
        const errorState = document.getElementById('error-state');
        const successState = document.getElementById('success-state');
        const formState = document.getElementById('form-state');
        
        // Form elements
        const form = document.getElementById('reset-form');
        const tokenInput = document.getElementById('token');
        const passwordInput = document.getElementById('password');
        const passwordConfirmInput = document.getElementById('password-confirm');
        const submitBtn = document.getElementById('submit-btn');
        const formError = document.getElementById('form-error');
        const displayName = document.getElementById('display-name');
        const passwordStrength = document.getElementById('password-strength');
        const minLength = passwordInput.minLength;   // set by the server (PASSWORD_MIN_LENGTH), for the strength bar
        
        // Show state
        function showState(state) {
            loadingState.style.display = 'none';
            errorState.style.display = 'none';
            successState.style.display = 'none';
            formState.style.display = 'none';
            
            if (state === 'loading') loadingState.style.display = 'block';
            else if (state === 'error') errorState.style.display = 'block';
            else if (state === 'success') successState.style.display = 'block';
            else if (state === 'form') formState.style.display = 'block';
        }
        
        // SHA-256 hash
        async function hashPassword(password) {
            const encoder = new TextEncoder();
            const data = encoder.encode(password);
            const hashBuffer = await crypto.subtle.digest('SHA-256', data);
            const hashArray = Array.from(new Uint8Array(hashBuffer));
            return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
        }
        
        // Check password strength
        function checkStrength(password) {
            let strength = 0;
            if (password.length >= minLength) strength++;
            if (password.length >= minLength + 2) strength++;
            if (/[A-Z]/.test(password) && /[a-z]/.test(password)) strength++;
            if (/[0-9]/.test(password)) strength++;
            if (/[^A-Za-z0-9]/.test(password)) strength++;
            
            passwordStrength.className = 'password-strength';
            if (password.length === 0) return;
            if (strength <= 2) passwordStrength.classList.add('weak');
            else if (strength <= 3) passwordStrength.classList.add('medium');
            else passwordStrength.classList.add('strong');
        }
        
        // Validate token on page load
        async function validateToken() {
            const token = tokenInput.value;
            
            if (!token || token.length !== 64) {
                document.getElementById('error-message').textContent = 'Invalid reset link. Please request a new password reset.';
                showState('error');
                return;
            }
            
            showState('loading');
            
            try {
                const response = await fetch(`/api/password-reset.php?token=${encodeURIComponent(token)}`);
                const data = await response.json();
                
                if (data.valid) {
                    displayName.textContent = data.vorname || 'User';
                    showState('form');
                } else {
                    document.getElementById('error-message').textContent = data.error || 'This reset link is invalid or has expired.';
                    showState('error');
                }
            } catch (error) {
                console.error('Token validation error:', error);
                document.getElementById('error-message').textContent = 'Could not validate reset link. Please try again.';
                showState('error');
            }
        }
        
        // Handle form submit
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            
            const password = passwordInput.value;
            const passwordConfirm = passwordConfirmInput.value;
            
            // Validation
            const problem = checkNewPassword(password, passwordConfirm, passwordInput.getAttribute('minlength'));
            if (problem) {
                formError.textContent = problem;
                formError.style.display = 'block';
                return;
            }
            
            formError.style.display = 'none';
            submitBtn.disabled = true;
            submitBtn.textContent = 'Resetting...';
            
            try {
                // Klartext via HTTPS — Server hasht mit Argon2id
                const response = await fetch('/api/password-reset.php', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        token: tokenInput.value,
                        password: password
                    })
                });
                
                const data = await response.json();
                
                if (data.success) {
                    showState('success');
                } else {
                    formError.textContent = data.error || 'Failed to reset password. Please try again.';
                    formError.style.display = 'block';
                    submitBtn.disabled = false;
                    submitBtn.textContent = 'Reset Password';
                }
            } catch (error) {
                console.error('Reset error:', error);
                formError.textContent = 'An error occurred. Please try again.';
                formError.style.display = 'block';
                submitBtn.disabled = false;
                submitBtn.textContent = 'Reset Password';
            }
        });
        
        // Password strength indicator
        passwordInput.addEventListener('input', () => {
            checkStrength(passwordInput.value);
        });
        
        // Init
        validateToken();
    </script>
</body>
</html>