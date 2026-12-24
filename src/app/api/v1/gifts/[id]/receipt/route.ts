import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { renderReceiptPdf } from '@/server/services/receipt-pdf';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  { params }: { params: { id: string } }
) {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    return NextResponse.json(
      { error: 'Unauthorized' },
      { status: 401 }
    );
  }

  const giftId = params.id;

  if (!giftId) {
    return NextResponse.json(
      { error: 'Gift ID is required' },
      { status: 400 }
    );
  }

  const gift = await prisma.gift.findUnique({
    where: { id: giftId },
    include: {
      sender: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
      recipient: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
  });

  if (!gift) {
    return NextResponse.json(
      { error: 'Gift not found' },
      { status: 404 }
    );
  }

  const userId = session.user.id;
  const isSender = gift.senderId === userId;
  const isRecipient = gift.recipientId === userId;

  if (!isSender && !isRecipient) {
    return NextResponse.json(
      { error: 'Forbidden' },
      { status: 403 }
    );
  }

  const senderName =
    gift.sender?.name || gift.sender?.email || 'Unknown sender';

  const unlockDate = gift.unlockDate
    ? new Date(gift.unlockDate).toISOString()
    : 'Not set';

  const receiptData = {
    giftId: gift.id,
    amountNgn: gift.amountNgn ?? gift.amount ?? 0,
    amountUsdc: gift.amountUsdc ?? 0,
    sender: senderName,
    occasion: gift.occasion ?? 'Gift',
    unlockDate,
    stellarTxHash: gift.stellarTxHash ?? 'N/A',
    branding: 'Lumigift',
  };

  try {
    const pdfBuffer = await renderReceiptPdf(receiptData);

    const filename = `lumigift-receipt-${gift.id}.pdf`;

    return new NextResponse(pdfBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(pdfBuffer.length),
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('Failed to generate receipt PDF:', error);
    return NextResponse.json(
      { error: 'Failed to generate receipt PDF' },
      { status: 500 }
    );
  }
}