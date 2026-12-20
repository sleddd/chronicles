import { useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useFreshSignIn } from '../hooks/useFreshSignIn.js';
import styled, { css } from 'styled-components';
import { useAuth } from '../contexts/AuthContext.js';
import { useEncryption, type KeySource } from '../contexts/EncryptionContext.js';
import { AuthTemplate } from '../components/templates/AuthTemplate.js';
import { useDarkAuthTheme } from '../hooks/useDarkAuthTheme.js';
import { LoginForm } from '../components/organisms/LoginForm.js';
import { Button } from '../components/atoms/Button.js';
import { Spinner } from '../components/atoms/Spinner.js';
import { TrustBrowser } from '../components/molecules/TrustBrowser.js';
import { PasskeyCancelled, PasskeyCannotUnlock, knownPasskeys, passkeysAvailable } from '../services/passkeys.js';
import { passkeySignInProblem } from '../utils/passkeyProblem.js';
import { isNativeApp } from '../services/nativeBridge.js';
import { deviceUnlockReadyFor, deviceUnlockSupported } from '../services/deviceUnlock.js';
import { DeviceUnlockOffer } from '../components/organisms/DeviceUnlockOffer.js';

const OtpWrap = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.spacing.md}px;
`;

const OtpHeading = styled.h1`
  font-family: ${({ theme }) => theme.fontFamily.serif};
  font-size: 25px;
  font-weight: 400;
  margin: 0 0 4px;
  color: ${({ theme }) => theme.colors.text};
`;

const OtpSubtext = styled.p`
  font-size: 16px;
  color: ${({ theme }) => theme.colors.textMuted};
  margin: 0;
`;

/* The code boxes are outlined like the sign-in fields (authFields): GlobalStyle strips
   every input's border with !important, so the outline needs the multi-class rules
   (as formKit's BoxInput does), and focus sets the whole border, not just its colour */
const codeBox = css`
  && {
    width: 100%;
    box-sizing: border-box;
    min-height: 56px;
    padding: 10px 14px;
    font-family: monospace;
    border: 1px solid var(--border-default) !important;
    border-radius: 12px;
    background: transparent !important;
    color: var(--text-primary);
    outline: none;
  }
  &&&&& { border: 1px solid var(--border-default) !important; }
  &&&&&:focus { border: 1px solid var(--color-accent) !important; }
  &::placeholder { color: var(--text-secondary); opacity: 0.85; }
`;

const OtpInput = styled.input`
  ${codeBox}
  && {
    font-size: 27px;
    letter-spacing: 6px;
    text-align: center;
  }
`;

const BackupInput = styled.input`
  ${codeBox}
  && { font-size: 17px; }
`;

const ToggleLink = styled.button`
  background: none;
  border: none;
  padding: 0;
  font-size: 15px;
  color: ${({ theme }) => theme.colors.textMuted};
  cursor: pointer;
  text-align: left;
  text-decoration: underline;
  &:hover { color: ${({ theme }) => theme.colors.text}; }
`;

const ErrorBanner = styled.div`
  padding: ${({ theme }) => theme.spacing.sm}px ${({ theme }) => theme.spacing.md}px;
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid ${({ theme }) => theme.colors.danger};
  border-radius: ${({ theme }) => theme.borderRadius.md}px;
  color: ${({ theme }) => theme.colors.danger};
  font-size: ${({ theme }) => theme.fontSize.sm}px;
`;

export function LoginView() {
  useDarkAuthTheme();
  const navigate = useNavigate();
  const { login, submitTotpCode, loginWithPasskey, cancel2FA, pending2FA, endSession } = useAuth();
  const { unlock, unlockWithPasskey, clearKey } = useEncryption();
  const freshSignIn = useFreshSignIn();
  // The passkey button shows only where the browser can open the journal with one
  const [canPasskey, setCanPasskey] = useState(false);
  useEffect(() => { void passkeysAvailable().then(setCanPasskey); }, []);

  // The password, held for the unlock after 2FA completes: in a ref, not
  // state (no copies in React's render history or devtools), and dropped as
  // soon as it's used, the code screen is left, or the 5-minute code window ends
  const savedPasswordRef = useRef('');
  const forgetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A passkey sign-in on a 2FA account: the touch's secret, held the same way
  // until the code is accepted — never sent, zeroed when used or abandoned
  const savedPrfRef = useRef<Uint8Array | null>(null);
  const forgetPassword = () => {
    savedPasswordRef.current = '';
    savedPrfRef.current?.fill(0);
    savedPrfRef.current = null;
    if (forgetTimerRef.current) { clearTimeout(forgetTimerRef.current); forgetTimerRef.current = null; }
  };
  useEffect(() => forgetPassword, []);

  // Inside Smith, the native app: after a sign-in with the password, Face ID /
  // Touch ID unlock is offered for next time (services/deviceUnlock.ts). The
  // password waits in a ref for the answer, and is dropped with it
  const signInEmailRef = useRef('');
  const deviceOfferSourceRef = useRef<KeySource | null>(null);
  const [offeringDeviceUnlock, setOfferingDeviceUnlock] = useState(false);
  useEffect(() => () => { deviceOfferSourceRef.current = null; }, []);
  /** True when the offer shows (the caller stops there); false to go straight on */
  const offerDeviceUnlock = async (source: KeySource): Promise<boolean> => {
    if (!(await deviceUnlockSupported()) || await deviceUnlockReadyFor(signInEmailRef.current)) return false;
    deviceOfferSourceRef.current = source;
    setOfferingDeviceUnlock(true);
    return true;
  };
  const finishDeviceOffer = () => {
    deviceOfferSourceRef.current = null;
    setOfferingDeviceUnlock(false);
    navigate('/dashboard');
  };
  // "Don't ask for a code on this browser for 30 days" (the code screen)
  const [trustBrowser, setTrustBrowser] = useState(false);

  // 2FA screen state
  const [otpCode, setOtpCode] = useState('');
  const [useBackup, setUseBackup] = useState(false);
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpError, setOtpError] = useState('');
  // Shown over the sign-in form after leaving the code screen
  const location = useLocation();
  // Sent here because the server ended the session (SessionEndedGate in App.tsx)
  const [signInNote, setSignInNote] = useState(() => {
    const note = (location.state as { signInNote?: unknown } | null)?.signInNote;
    return typeof note === 'string' ? note : '';
  });
  // …or after this page is already showing (signing out clears the user first, which lands here)
  useEffect(() => {
    const note = (location.state as { signInNote?: unknown } | null)?.signInNote;
    if (typeof note === 'string') setSignInNote(note);
  }, [location.state]);

  // Back to the sign-in form (the code screen's link, or a timed-out session)
  const leave2FA = (note = '') => {
    cancel2FA();
    // The sign-in is off: this tab no longer counts as one that is signing in
    clearKey();
    setOtpCode(''); setOtpError(''); setUseBackup(false);
    forgetPassword();
    setSignInNote(note);
  };

  /** A session with no key is no use to anyone: if the key didn't open, end what the sign-in started */
  const abandon = async () => {
    clearKey();
    await endSession().catch(() => {});
  };

  const handleLogin = async (email: string, password: string) => {
    // Nothing of whoever used this tab last carries over into this sign-in
    await freshSignIn(email);
    signInEmailRef.current = email;
    let encryptionData: Awaited<ReturnType<typeof login>>;
    try {
      encryptionData = await login(email, password);
    } catch (err) {
      clearKey();
      throw err;
    }

    if (encryptionData === null) {
      // 2FA required — keep the password for the unlock once the code is in
      forgetPassword();
      savedPasswordRef.current = password;
      forgetTimerRef.current = setTimeout(forgetPassword, 5 * 60 * 1000);
      return;
    }

    if (!encryptionData.kekSalt || !encryptionData.encryptedMasterKey || !encryptionData.kekWrapIv) {
      await abandon();
      throw new Error('This account has no key to open. Use your recovery key.');
    }
    try {
      await unlock(password, encryptionData.kekSalt, encryptionData.encryptedMasterKey, encryptionData.kekWrapIv, encryptionData.kekIterations);
    } catch {
      await abandon();
      throw new Error('Your journal couldn’t be opened. Try again.');
    }

    if (isNativeApp() && await offerDeviceUnlock({
      kind: 'password', password,
      params: { kekSalt: encryptionData.kekSalt, encryptedMasterKey: encryptionData.encryptedMasterKey, kekWrapIv: encryptionData.kekWrapIv, kekIterations: encryptionData.kekIterations },
    })) return;
    navigate('/dashboard');
  };

  /** One touch: the passkey signs in, and its secret opens the key */
  const handlePasskey = async (any = false) => {
    setSignInNote('');
    await freshSignIn();
    let signedIn = false;
    try {
      const result = await loginWithPasskey({ any });
      if (result.requires2FA) {
        // 2FA on: the touch stood in for the password; hold its secret for the
        // unlock once the code is in (the code screen shows now)
        forgetPassword();
        savedPrfRef.current = result.prf;
        forgetTimerRef.current = setTimeout(forgetPassword, 5 * 60 * 1000);
        return;
      }
      signedIn = true;
      try {
        await unlockWithPasskey(result.prf, result.wrap);
      } finally {
        result.prf.fill(0);
      }
      navigate('/dashboard');
    } catch (err) {
      if (signedIn) await abandon(); else clearKey();
      if (err instanceof PasskeyCancelled) return;
      if (err instanceof PasskeyCannotUnlock) throw err;
      throw new Error(passkeySignInProblem(err, signedIn));
    }
  };

  const handleSubmitOtp = async () => {
    const code = useBackup ? otpCode.trim() : otpCode.replace(/\D/g, '');
    if (!code) return;
    setOtpLoading(true);
    setOtpError('');
    try {
      const result = await submitTotpCode(code, trustBrowser && !useBackup);
      if (result.passkey) {
        // A passkey sign-in: its held secret opens that passkey's wrap
        const prf = savedPrfRef.current;
        if (!prf) {
          await abandon();
          leave2FA('Your verification timed out. Sign in again.');
          return;
        }
        try {
          await unlockWithPasskey(prf, result.passkey);
        } catch {
          await abandon();
          leave2FA('Your journal couldn’t be opened. Sign in again.');
          return;
        } finally {
          forgetPassword();
        }
        navigate('/dashboard');
        return;
      }
      const encryptionData = result.encryption;
      if (!encryptionData?.kekSalt || !encryptionData.encryptedMasterKey || !encryptionData.kekWrapIv) {
        await abandon();
        leave2FA('This account has no key to open. Use your recovery key.');
        return;
      }
      try {
        await unlock(savedPasswordRef.current, encryptionData.kekSalt, encryptionData.encryptedMasterKey, encryptionData.kekWrapIv, encryptionData.kekIterations);
      } catch {
        await abandon();
        leave2FA('Your journal couldn’t be opened. Sign in again.');
        return;
      }
      const passwordSource: KeySource = {
        kind: 'password', password: savedPasswordRef.current,
        params: { kekSalt: encryptionData.kekSalt, encryptedMasterKey: encryptionData.encryptedMasterKey, kekWrapIv: encryptionData.kekWrapIv, kekIterations: encryptionData.kekIterations },
      };
      forgetPassword();
      if (isNativeApp() && await offerDeviceUnlock(passwordSource)) return;
      navigate('/dashboard');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid code';
      // The session timed out (5 minutes): there's nothing left to retry, so
      // go back to the sign-in form rather than leaving the screen stuck
      if (/expired|log in again/i.test(message)) leave2FA('Your verification timed out. Sign in again.');
      else setOtpError(message);
    } finally {
      setOtpLoading(false);
    }
  };

  if (offeringDeviceUnlock) {
    return (
      <AuthTemplate title="Chronicles" brand srTitle="Unlock with Face ID or Touch ID">
        <DeviceUnlockOffer source={() => deviceOfferSourceRef.current} onDone={finishDeviceOffer} />
      </AuthTemplate>
    );
  }

  if (pending2FA) {
    return (
      <AuthTemplate
        title="Chronicles"
        brand
        footer={<>Having trouble? <Link to="/recover">Use recovery key</Link></>}
      >
        <OtpWrap>
          <div>
            <OtpHeading>Two-step verification</OtpHeading>
            <OtpSubtext>
              {useBackup
                ? 'Enter one of your backup codes'
                : 'Enter the 6-digit code from your authenticator app'}
            </OtpSubtext>
          </div>

          {otpError && <ErrorBanner role="alert">{otpError}</ErrorBanner>}

          {useBackup ? (
            <BackupInput
              autoFocus
              aria-label="Backup code"
              autoComplete="off"
              placeholder="xxxxxx-xxxxxx"
              value={otpCode}
              onChange={e => setOtpCode(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleSubmitOtp()}
            />
          ) : (
            <OtpInput
              autoFocus
              aria-label="Authentication code"
              autoComplete="one-time-code"
              type="text"
              inputMode="numeric"
              maxLength={6}
              placeholder="000000"
              value={otpCode}
              onChange={e => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              onKeyDown={e => e.key === 'Enter' && handleSubmitOtp()}
            />
          )}

          {!useBackup && <TrustBrowser checked={trustBrowser} onChange={setTrustBrowser} />}

          <Button
            type="button"
            variant="secondary"
            fullWidth
            disabled={otpLoading || !otpCode}
            onClick={handleSubmitOtp}
          >
            {otpLoading ? <Spinner size={18} /> : 'Verify'}
          </Button>

          <ToggleLink
            type="button"
            onClick={() => { setUseBackup(b => !b); setOtpCode(''); setOtpError(''); }}
          >
            {useBackup ? 'Use authenticator app instead' : 'Use a backup code instead'}
          </ToggleLink>
          <ToggleLink type="button" onClick={() => leave2FA()}>
            Back to sign in
          </ToggleLink>
        </OtpWrap>
      </AuthTemplate>
    );
  }

  return (
    <AuthTemplate
      title="Welcome back"
      brand
      srTitle="Sign in to Chronicles"
      footer={<>New here? <Link to="/sign-up">Create an account</Link></>}
    >
      {signInNote && <ErrorBanner role="status">{signInNote}</ErrorBanner>}
      <LoginForm
        onSubmit={async (email, password) => { setSignInNote(''); await handleLogin(email, password); }}
        onForgotPassword={() => navigate('/recover')}
        onPasskey={canPasskey ? handlePasskey : undefined}
        passkeyChoice={canPasskey && knownPasskeys().length > 0}
      />
    </AuthTemplate>
  );
}
