import type { Metadata } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import './globals.css';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

export const metadata: Metadata = {
  title: 'VocaText — AI Audio & Video Transcription',
  description:
    'Upload audio or video and get a clean, polished transcription powered by AI. Supports 90+ languages with optional translation.',
  metadataBase: new URL('https://vocatext.app'),
  openGraph: {
    title: 'VocaText — AI Audio & Video Transcription',
    description: 'Upload audio or video and get a clean, polished transcription powered by AI.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'VocaText',
    description: 'AI-powered audio & video transcription with polish and translation.',
  },
  other: {
    'theme-color': '#09090b',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className={`${geistSans.variable} ${geistMono.variable} font-sans antialiased`}>
        {children}
      </body>
    </html>
  );
}
