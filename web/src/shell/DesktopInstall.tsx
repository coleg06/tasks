import { Download, Monitor } from 'lucide-react';
import { useEffect, useState } from 'react';
import { tenantProfile } from '../../../shared/tenant-profile';
import { isFramed } from '../api/embed';
import { browserDemo } from '../api/transport';
import { Modal } from '../ui/Modal';
import '../tasks/account-dialogs.css';

type InstallPrompt = Event & {
  prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

// Listen while the workspace is still loading or signing in. Chromium offers a
// single-use prompt, and may fire it before the account menu is mounted.
export function useDesktopInstall() {
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState<InstallPrompt>();
  const [installed, setInstalled] = useState(false);
  const available =
    !browserDemo &&
    !isFramed() &&
    window.isSecureContext &&
    /Macintosh/.test(navigator.userAgent) &&
    navigator.maxTouchPoints < 2 && // iPadOS can present a desktop Mac user agent.
    !window.matchMedia('(display-mode: standalone)').matches &&
    !installed;

  useEffect(() => {
    if (!available) return;
    function offer(event: Event) {
      if (!('prompt' in event) || typeof event.prompt !== 'function') return;
      event.preventDefault();
      setPrompt(event as InstallPrompt);
    }
    function complete() {
      setInstalled(true);
      setPrompt(undefined);
      setOpen(false);
    }
    window.addEventListener('beforeinstallprompt', offer);
    window.addEventListener('appinstalled', complete);
    return () => {
      window.removeEventListener('beforeinstallprompt', offer);
      window.removeEventListener('appinstalled', complete);
    };
  }, [available]);

  async function install() {
    if (!prompt) return;
    setPrompt(undefined);
    try {
      if ((await prompt.prompt()).outcome === 'accepted') setOpen(false);
    } catch {
      // The browser may have withdrawn the offer. Keep the manual steps available.
    }
  }

  return {
    onInstall: available ? () => setOpen(true) : undefined,
    dialog: available && open && (
      <Modal
        open
        title="Install on Mac"
        description={`Open ${tenantProfile.productName} in its own window from the Dock or Spotlight. If asked, sign in with your existing workspace account.`}
        icon={<Monitor />}
        className="account-dialog"
        onOpenChange={setOpen}
      >
        {prompt ? (
          <div className="account-actions">
            <button className="button-primary" type="button" onClick={() => void install()}>
              <Download aria-hidden="true" size={16} />
              Install {tenantProfile.productName}
            </button>
          </div>
        ) : (
          <>
            <section className="account-section">
              <h3>Safari on macOS Sonoma or later</h3>
              <p>
                Choose <b>File → Add to Dock</b>. Name the app and click <b>Add</b>.
              </p>
            </section>
            <section className="account-section">
              <h3>Chrome</h3>
              <p>
                Click the install icon in the address bar or choose{' '}
                <b>More → Cast, save, and share → Install page as app</b>. Confirm the installation.
              </p>
            </section>
          </>
        )}
      </Modal>
    ),
  };
}
