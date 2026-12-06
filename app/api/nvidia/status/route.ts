import { NextResponse } from 'next/server';
import { getEffectiveNvidiaKey } from '@/lib/nvidia-key-store';

export async function GET() {
  const { apiKey, source } = getEffectiveNvidiaKey();
  return NextResponse.json({
    ready: Boolean(apiKey),
    source,
  });
}
