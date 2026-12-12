import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

const DAY_MS = 24 * 60 * 60 * 1000
const GRACE_MS = 5 * 60 * 1000

/**
 * GET /api/ai/health  (admin+)
 *
 * Last-24h pulse of the AI auto-reply so a silent failure shows up:
 * customers still waiting for an answer, threads handed to a human, and
 * AI replies sent.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const since = new Date(Date.now() - DAY_MS).toISOString()
    const graceCutoff = Date.now() - GRACE_MS

    const [{ data: convs, error }, handoffs, aiReplies] = await Promise.all([
      supabase
        .from('conversations')
        .select('id, last_inbound_at')
        .eq('account_id', accountId)
        .gte('last_inbound_at', since)
        .limit(500),
      supabase
        .from('conversations')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
        .eq('ai_autoreply_disabled', true)
        .not('ai_handoff_summary', 'is', null)
        .gte('updated_at', since),
      supabase
        .from('messages')
        .select('id, conversations!inner(account_id)', {
          count: 'exact',
          head: true,
        })
        .eq('conversations.account_id', accountId)
        .eq('ai_generated', true)
        .gte('created_at', since),
    ])
    if (error) throw error

    const waiting = (convs ?? []).filter(
      (c) =>
        c.last_inbound_at && new Date(c.last_inbound_at).getTime() < graceCutoff,
    )
    let unanswered = 0
    if (waiting.length > 0) {
      const { data: out } = await supabase
        .from('messages')
        .select('conversation_id, created_at')
        .in('conversation_id', waiting.map((c) => c.id))
        .in('sender_type', ['agent', 'bot'])
        .gte('created_at', since)
      const lastOut = new Map<string, number>()
      for (const m of out ?? []) {
        const ts = new Date(m.created_at).getTime()
        if (ts > (lastOut.get(m.conversation_id) ?? 0))
          lastOut.set(m.conversation_id, ts)
      }
      unanswered = waiting.filter(
        (c) =>
          (lastOut.get(c.id) ?? 0) < new Date(c.last_inbound_at!).getTime(),
      ).length
    }

    return NextResponse.json({
      unanswered,
      handoffs: handoffs.count ?? 0,
      ai_replies: aiReplies.count ?? 0,
    })
  } catch (err) {
    console.error('[ai/health GET] failed:', err)
    return toErrorResponse(err)
  }
}
