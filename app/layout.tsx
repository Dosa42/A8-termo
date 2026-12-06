import type { Metadata } from 'next';
import { Plus_Jakarta_Sans, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const jakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-jakarta',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-jetbrains',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'ZVM Konsol — TUI PTY & NVIDIA Embedding',
  description:
    'ZVM ve ttyd 7681 sunucuları için WebSocket PTY köprüsü ve NVIDIA NIM embedding paneli.',
  openGraph: {
    title: 'ZVM Konsol — TUI PTY & NVIDIA Embedding',
    description:
      'ZVM ve ttyd 7681 sunucuları için WebSocket PTY köprüsü ve NVIDIA NIM embedding paneli.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ZVM Konsol — TUI PTY & NVIDIA Embedding',
    description:
      'ZVM ve ttyd 7681 sunucuları için WebSocket PTY köprüsü ve NVIDIA NIM embedding paneli.',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="tr"
      className={`dark ${jakartaSans.variable} ${jetbrainsMono.variable}`}
    >
      <body
        className="font-sans bg-[#0B0D10] text-[#E6E9EF] antialiased selection:bg-[#E5A93C]/25 selection:text-[#F8D07A]"
        suppressHydrationWarning
      >
        {children}
      </body>
    </html>
  );
}
