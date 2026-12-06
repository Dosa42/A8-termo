import { NextRequest, NextResponse } from 'next/server';
import {
  getEffectiveNvidiaKey,
  setRuntimeNvidiaKey,
} from '@/lib/nvidia-key-store';

export async function GET() {
  const { apiKey, source } = getEffectiveNvidiaKey();
  return NextResponse.json({
    ready: Boolean(apiKey),
    source,
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { apiKey?: string };
    const key = body.apiKey?.trim();
    if (!key || key.length < 10) {
      return NextResponse.json(
        { error: 'Geçersiz NVIDIA API anahtarı formatı.' },
        { status: 400 }
      );
    }
    const success = setRuntimeNvidiaKey(key);
    if (!success) {
      return NextResponse.json(
        { error: 'API anahtarı kaydedilemedi.' },
        { status: 400 }
      );
    }
    const effective = getEffectiveNvidiaKey();
    return NextResponse.json({
      ready: true,
      source: effective.source,
    });
  } catch {
    return NextResponse.json({ error: 'Geçersiz JSON isteği.' }, { status: 400 });
  }
}
