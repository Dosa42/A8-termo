import type { HostProfile, QuickAction } from './types';

export const BUILTIN_HOSTS: HostProfile[] = [
  {
    id: 'zvm-harpist',
    name: 'ZVM PTY Host',
    subtitle: 'harpist-arbitrate-elbow · JSON WS',
    url: 'wss://harpist-arbitrate-elbow.ngrok-free.dev/ws',
    protocol: 'zvm-json',
    authMode: 'basic',
    username: 'uagl-a8-admin',
    skipNgrokWarning: true,
    isBuiltin: true,
  },
  {
    id: 'a8-ttyd',
    name: 'A8 Konsol ttyd',
    subtitle: 'SM-A530F · Alpine 7.4-rc4 · ttyd 7681',
    url: 'https://fernlike-profusely-stunner.ngrok-free.dev',
    protocol: 'ttyd',
    authMode: 'none',
    username: '',
    skipNgrokWarning: true,
    isBuiltin: true,
  },
];

export const QUICK_ACTIONS: QuickAction[] = [
  {
    id: 'ctrl-c',
    label: 'Ctrl+C',
    command: '',
    rawBytes: '\x03',
    category: 'control',
  },
  {
    id: 'ctrl-l',
    label: 'Temizle',
    command: '',
    rawBytes: '\x0c',
    category: 'control',
  },
  {
    id: 'tab',
    label: 'Tab',
    command: '',
    rawBytes: '\t',
    category: 'control',
  },
  {
    id: 'esc',
    label: 'Esc',
    command: '',
    rawBytes: '\x1b',
    category: 'control',
  },
  {
    id: 'addrs',
    label: 'Adresler',
    command: 'ip -4 addr; ip route',
    category: 'network',
  },
  {
    id: 'wifi',
    label: 'Wi-Fi',
    command: 'wpa_cli -i wlan0 status',
    category: 'network',
  },
  {
    id: 'bat0',
    label: 'bat0',
    command: 'ip link show bat0',
    category: 'network',
  },
  {
    id: 'listeners',
    label: 'Dinleyenler',
    command: "netstat -lnt | grep -E ':22|:7081|:7681' || ss -lnt",
    category: 'network',
  },
  {
    id: 'disk',
    label: 'Disk',
    command: 'df -h',
    category: 'system',
  },
  {
    id: 'mem',
    label: 'Bellek',
    command: 'free -m',
    category: 'system',
  },
];
