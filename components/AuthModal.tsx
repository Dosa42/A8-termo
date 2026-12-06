'use client';

import { useState } from 'react';
import { Eye, EyeOff, KeyRound, Plus, X } from 'lucide-react';
import type { AuthMode, HostProfile, PtyProtocol } from '@/lib/types';

interface AuthModalProps {
  isOpen: boolean;
  mode: 'edit' | 'create';
  initialHost: HostProfile;
  initialSecret: string;
  onClose: () => void;
  onSave: (host: HostProfile, secret: string, shouldConnect: boolean) => void;
}

export default function AuthModal({
  isOpen,
  mode,
  initialHost,
  initialSecret,
  onClose,
  onSave,
}: AuthModalProps) {
  const [name, setName] = useState(
    mode === 'create' ? '' : initialHost.name
  );
  const [subtitle, setSubtitle] = useState(
    mode === 'create' ? '' : initialHost.subtitle
  );
  const [url, setUrl] = useState(
    mode === 'create' ? '' : initialHost.url
  );
  const [protocol, setProtocol] = useState<PtyProtocol>(
    mode === 'create' ? 'zvm-json' : initialHost.protocol
  );
  const [authMode, setAuthMode] = useState<AuthMode>(
    mode === 'create' ? 'basic' : initialHost.authMode
  );
  const [username, setUsername] = useState(
    mode === 'create' ? '' : initialHost.username
  );
  const [secret, setSecret] = useState(mode === 'create' ? '' : initialSecret);
  const [skipNgrokWarning, setSkipNgrokWarning] = useState(
    mode === 'create' ? true : initialHost.skipNgrokWarning
  );
  const [showSecret, setShowSecret] = useState(false);
  const [error, setError] = useState('');

  if (!isOpen) return null;

  const handleSubmit = (shouldConnect: boolean) => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setError('Lütfen geçerli bir Host URL adresi girin.');
      return;
    }
    const trimmedName = name.trim() || 'Özel ZVM Düğümü';
    const nextHost: HostProfile = {
      id:
        mode === 'create'
          ? `custom-${Date.now()}`
          : initialHost.id,
      name: trimmedName,
      subtitle:
        subtitle.trim() ||
        `${protocol === 'ttyd' ? 'ttyd 7681' : protocol === 'zvm-json' ? 'JSON WS' : protocol}`,
      url: trimmedUrl,
      protocol,
      authMode,
      username: username.trim(),
      skipNgrokWarning,
      isBuiltin: mode === 'create' ? false : initialHost.isBuiltin,
    };
    onSave(nextHost, secret, shouldConnect);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="w-full max-w-lg bg-[#111419] border border-white/[0.12] rounded-lg shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5">
            {mode === 'create' ? (
              <Plus className="w-4 h-4 text-[#E5A93C]" aria-hidden="true" />
            ) : (
              <KeyRound className="w-4 h-4 text-[#E5A93C]" aria-hidden="true" />
            )}
            <h2
              id="auth-modal-title"
              className="text-sm font-semibold text-[#F3F4F6]"
            >
              {mode === 'create'
                ? 'Yeni ZVM / PTY Düğümü Ekle'
                : 'Jeton ve Bağlantı Ayarları'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Ayarları kapat"
            className="p-1.5 text-neutral-400 hover:text-white rounded-md hover:bg-white/[0.06] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          className="p-5 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit(true);
          }}
        >
          {error && (
            <div
              role="alert"
              className="px-3 py-2 text-xs text-red-300 bg-red-950/50 border border-red-500/30 rounded-md"
            >
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="modal-host-name"
                className="block text-xs font-medium text-neutral-300 mb-1.5"
              >
                Düğüm Adı
              </label>
              <input
                id="modal-host-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="ZVM PTY Host"
                className="w-full h-9 px-3 text-xs bg-[#0B0D10] text-white border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
              />
            </div>

            <div>
              <label
                htmlFor="modal-protocol"
                className="block text-xs font-medium text-neutral-300 mb-1.5"
              >
                Protokol
              </label>
              <select
                id="modal-protocol"
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as PtyProtocol)}
                className="w-full h-9 px-2.5 text-xs font-mono bg-[#0B0D10] text-white border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
              >
                <option value="zvm-json">ZVM JSON WS (input/output)</option>
                <option value="ttyd">ttyd 7681 (Binary WS)</option>
                <option value="raw-ws">Raw Text WebSocket</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="modal-host-url"
              className="block text-xs font-medium text-neutral-300 mb-1.5"
            >
              WebSocket / Tünel Adresi
            </label>
            <input
              id="modal-host-url"
              type="text"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (error) setError('');
              }}
              placeholder="wss://harpist-arbitrate-elbow.ngrok-free.dev/ws"
              spellCheck={false}
              className="w-full h-9 px-3 text-xs font-mono bg-[#0B0D10] text-white border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
            />
          </div>

          <div>
            <label
              htmlFor="modal-host-subtitle"
              className="block text-xs font-medium text-neutral-300 mb-1.5"
            >
              Cihaz / Ortam Notu
            </label>
            <input
              id="modal-host-subtitle"
              type="text"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              placeholder="SM-A530F · Alpine 7.4-rc4 · ttyd 7681"
              className="w-full h-9 px-3 text-xs font-mono bg-[#0B0D10] text-white border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
            />
          </div>

          <div className="pt-2 border-t border-white/[0.08] space-y-3">
            <div>
              <label
                htmlFor="modal-auth-mode"
                className="block text-xs font-medium text-neutral-300 mb-1.5"
              >
                Kimlik Doğrulama (Sunucu Köprüsü Başlıkları)
              </label>
              <select
                id="modal-auth-mode"
                value={authMode}
                onChange={(e) => setAuthMode(e.target.value as AuthMode)}
                className="w-full h-9 px-2.5 text-xs bg-[#0B0D10] text-white border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
              >
                <option value="basic">Basic Auth (Kullanıcı Adı + Parola)</option>
                <option value="bearer">Bearer Jeton (Authorization: Bearer)</option>
                <option value="none">Kimlik Doğrulama Yok</option>
              </select>
            </div>

            {authMode !== 'none' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {authMode === 'basic' && (
                  <div>
                    <label
                      htmlFor="modal-username"
                      className="block text-xs font-medium text-neutral-300 mb-1.5"
                    >
                      Kullanıcı Adı
                    </label>
                    <input
                      id="modal-username"
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="uagl-a8-admin"
                      autoComplete="off"
                      className="w-full h-9 px-3 text-xs font-mono bg-[#0B0D10] text-white border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
                    />
                  </div>
                )}

                <div className={authMode === 'bearer' ? 'sm:col-span-2' : ''}>
                  <label
                    htmlFor="modal-secret"
                    className="block text-xs font-medium text-neutral-300 mb-1.5"
                  >
                    {authMode === 'basic' ? 'Parola / Anahtar' : 'Bearer Jeton'}
                  </label>
                  <div className="relative">
                    <input
                      id="modal-secret"
                      type={showSecret ? 'text' : 'password'}
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                      placeholder="Yalnızca aktif oturumda bellekte tutulur"
                      autoComplete="new-password"
                      className="w-full h-9 pl-3 pr-9 text-xs font-mono bg-[#0B0D10] text-white border border-white/[0.1] rounded-md focus:outline-none focus:border-[#E5A93C]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSecret((prev) => !prev)}
                      aria-label={showSecret ? 'Parolayı gizle' : 'Parolayı göster'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-white"
                    >
                      {showSecret ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer select-none pt-1">
              <input
                type="checkbox"
                checked={skipNgrokWarning}
                onChange={(e) => setSkipNgrokWarning(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-white/20 bg-[#0B0D10] accent-[#E5A93C]"
              />
              <span>
                <code className="font-mono text-[11px] text-neutral-200">
                  ngrok-skip-browser-warning: 1
                </code>{' '}
                başlığını ekle
              </span>
            </label>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 text-xs font-medium text-neutral-300 hover:text-white bg-transparent hover:bg-white/[0.05] border border-white/[0.1] rounded-md transition-colors"
            >
              Vazgeç
            </button>
            <button
              type="button"
              onClick={() => handleSubmit(false)}
              className="h-9 px-4 text-xs font-medium text-neutral-100 bg-[#181C24] hover:bg-[#222834] border border-white/[0.12] rounded-md transition-colors"
            >
              Kaydet
            </button>
            <button
              type="submit"
              className="h-9 px-4 text-xs font-semibold text-[#0B0D10] bg-[#E5A93C] hover:bg-[#F0B94D] rounded-md transition-colors"
            >
              Kaydet ve Bağlan
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
