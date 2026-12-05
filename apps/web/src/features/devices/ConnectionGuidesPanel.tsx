import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Globe,
  Laptop,
  Network,
  ShieldCheck,
} from 'lucide-react';
import { AmbientGlowCard } from '../../design-system';

type GuideMode = 'browser' | 'tailscale' | 'agent';

export function ConnectionGuidesPanel() {
  const { t } = useTranslation();
  const [open, setOpen] = useState<boolean>(true);
  const [activeGuide, setActiveGuide] = useState<GuideMode>('browser');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyText = (id: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const tailscaleInstallCmd = `winget install Tailscale.Tailscale\nwinget install Rclone.Rclone`;
  const tailscaleRunCmd = `rclone serve webdav "C:\\FMKAL-Cloud" --addr 127.0.0.1:8080 --user fmkal --pass GucluSifre123!\ntailscale funnel 8080`;

  return (
    <AmbientGlowCard glow="blue" glowIntensity="subtle" padding="md">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="w-full flex items-center justify-between gap-3 text-left cursor-pointer"
      >
        <div className="flex items-center gap-2.5">
          <BookOpen
            size={18}
            className="text-[var(--fmkal-cyber-electric)] shrink-0"
          />
          <div>
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
              {t('devices.guides.title')}
            </h2>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('devices.guides.subtitle')}
            </p>
          </div>
        </div>
        {open ? (
          <ChevronUp size={16} className="text-[var(--fmkal-text-muted)]" />
        ) : (
          <ChevronDown size={16} className="text-[var(--fmkal-text-muted)]" />
        )}
      </button>

      {open && (
        <div className="mt-4 pt-4 border-t border-[var(--fmkal-surface-divider)] flex flex-col gap-4">
          {/* Guide Mode Tabs */}
          <div className="flex flex-wrap gap-2">
            {(
              [
                {
                  id: 'browser',
                  label: t('devices.modes.browser'),
                  icon: <Globe size={14} />,
                },
                {
                  id: 'tailscale',
                  label: t('devices.modes.tailscale'),
                  icon: <Network size={14} />,
                },
                {
                  id: 'agent',
                  label: t('devices.modes.agent'),
                  icon: <Laptop size={14} />,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveGuide(tab.id)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
                  activeGuide === tab.id
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          {/* Guide 1: Browser Folder (Zero Install + PWA) */}
          {activeGuide === 'browser' && (
            <div className="flex flex-col gap-3 text-xs text-[var(--fmkal-text-secondary)]">
              <ol className="flex flex-col gap-2.5 list-decimal list-inside">
                <li>
                  <strong className="text-[var(--fmkal-text-primary)]">
                    {t('devices.guides.browser.step1Title')}
                  </strong>{' '}
                  — {t('devices.guides.browser.step1Desc')}
                </li>
                <li>
                  <strong className="text-[var(--fmkal-text-primary)]">
                    {t('devices.guides.browser.step2Title')}
                  </strong>{' '}
                  — {t('devices.guides.browser.step2Desc')}
                </li>
                <li>
                  <strong className="text-[var(--fmkal-text-primary)]">
                    {t('devices.guides.browser.step3Title')}
                  </strong>{' '}
                  — {t('devices.guides.browser.step3Desc')}
                </li>
              </ol>
              <div className="flex items-start gap-2 rounded-xl px-3.5 py-2.5 bg-[var(--fmkal-accent-emerald-soft)] border border-[var(--fmkal-accent-emerald)]/30 text-[var(--fmkal-text-primary)]">
                <ShieldCheck
                  size={15}
                  className="text-[var(--fmkal-accent-emerald)] shrink-0 mt-0.5"
                />
                <span>{t('devices.guides.browser.securityNote')}</span>
              </div>
            </div>
          )}

          {/* Guide 2: Tailscale + Rclone / WebDAV */}
          {activeGuide === 'tailscale' && (
            <div className="flex flex-col gap-3 text-xs text-[var(--fmkal-text-secondary)]">
              <ol className="flex flex-col gap-3 list-decimal list-inside">
                <li>
                  <strong className="text-[var(--fmkal-text-primary)]">
                    {t('devices.guides.tailscale.step1Title')}
                  </strong>{' '}
                  — {t('devices.guides.tailscale.step1Desc')}
                  <div className="mt-2 rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]">
                    <div className="flex justify-end mb-1">
                      <button
                        type="button"
                        onClick={() => copyText('ts-inst', tailscaleInstallCmd)}
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--fmkal-cyber-electric)] hover:underline cursor-pointer"
                      >
                        {copiedId === 'ts-inst' ? (
                          <CheckCircle2 size={12} />
                        ) : (
                          <Copy size={12} />
                        )}
                        {copiedId === 'ts-inst'
                          ? t('common.copied')
                          : t('common.copy')}
                      </button>
                    </div>
                    <pre className="font-mono text-[11px] overflow-x-auto whitespace-pre-wrap text-[var(--fmkal-text-primary)]">
                      {tailscaleInstallCmd}
                    </pre>
                  </div>
                </li>
                <li>
                  <strong className="text-[var(--fmkal-text-primary)]">
                    {t('devices.guides.tailscale.step2Title')}
                  </strong>{' '}
                  — {t('devices.guides.tailscale.step2Desc')}
                  <div className="mt-2 rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]">
                    <div className="flex justify-end mb-1">
                      <button
                        type="button"
                        onClick={() => copyText('ts-run', tailscaleRunCmd)}
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--fmkal-cyber-electric)] hover:underline cursor-pointer"
                      >
                        {copiedId === 'ts-run' ? (
                          <CheckCircle2 size={12} />
                        ) : (
                          <Copy size={12} />
                        )}
                        {copiedId === 'ts-run'
                          ? t('common.copied')
                          : t('common.copy')}
                      </button>
                    </div>
                    <pre className="font-mono text-[11px] overflow-x-auto whitespace-pre-wrap text-[var(--fmkal-text-primary)]">
                      {tailscaleRunCmd}
                    </pre>
                  </div>
                </li>
                <li>
                  <strong className="text-[var(--fmkal-text-primary)]">
                    {t('devices.guides.tailscale.step3Title')}
                  </strong>{' '}
                  — {t('devices.guides.tailscale.step3Desc')}
                </li>
              </ol>
              <div className="flex items-start gap-2 rounded-xl px-3.5 py-2.5 bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-cyber-electric)]/30 text-[var(--fmkal-text-primary)]">
                <ShieldCheck
                  size={15}
                  className="text-[var(--fmkal-cyber-electric)] shrink-0 mt-0.5"
                />
                <span>{t('devices.guides.tailscale.securityNote')}</span>
              </div>
            </div>
          )}

          {/* Guide 3: FMKAL Go Agent / Docker */}
          {activeGuide === 'agent' && (
            <div className="flex flex-col gap-3 text-xs text-[var(--fmkal-text-secondary)]">
              <ol className="flex flex-col gap-2.5 list-decimal list-inside">
                <li>
                  <strong className="text-[var(--fmkal-text-primary)]">
                    {t('devices.guides.agent.step1Title')}
                  </strong>{' '}
                  — {t('devices.guides.agent.step1Desc')}
                </li>
                <li>
                  <strong className="text-[var(--fmkal-text-primary)]">
                    {t('devices.guides.agent.step2Title')}
                  </strong>{' '}
                  — {t('devices.guides.agent.step2Desc')}
                </li>
                <li>
                  <strong className="text-[var(--fmkal-text-primary)]">
                    {t('devices.guides.agent.step3Title')}
                  </strong>{' '}
                  — {t('devices.guides.agent.step3Desc')}
                </li>
              </ol>
              <div className="flex items-start gap-2 rounded-xl px-3.5 py-2.5 bg-[var(--fmkal-accent-emerald-soft)] border border-[var(--fmkal-accent-emerald)]/30 text-[var(--fmkal-text-primary)]">
                <ShieldCheck
                  size={15}
                  className="text-[var(--fmkal-accent-emerald)] shrink-0 mt-0.5"
                />
                <span>{t('devices.guides.agent.securityNote')}</span>
              </div>
            </div>
          )}
        </div>
      )}
    </AmbientGlowCard>
  );
}
