import { supabaseAdmin } from './admin-client'
import { loadAiConfig } from './config'
import { buildConversationContext } from './context'
import { retrieveKnowledge } from './knowledge'
import { generateReply } from './generate'
import { buildSystemPrompt } from './defaults'
import { buildHandoffSummary } from './handoff'
import { getT } from '@/lib/i18n/translate'
import {
  aiDebounceMs,
  aiHandoffPatienceMs,
  aiReplyWhenOwned,
} from './defaults'
import { isOpenNow, parseBusinessHours } from './hours'

/** A flow/automation reply this fresh means it already answered the inbound. */
const AUTOMATION_QUIET_MS = 60_000
import { logAiUsage } from './usage'
import { latestUserMessage } from './query'
import { detectEscalation } from './escalation'
import {
  engineSendText,
  loadAccountMetaCredentials,
} from '@/lib/flows/meta-send'
import { sendTypingIndicator } from '@/lib/whatsapp/meta-api'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
  /** Meta's wamid of the customer message we're replying to. When set,
   *  a typing indicator (which also marks it read) is shown while the
   *  reply is generated. Optional so older callers keep working. */
  inboundMessageId?: string
  /** True for an image / voice / file / sticker with no text: skip the LLM
   *  and ask the customer to type their question. */
  nonText?: boolean
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *   - the per-conversation reply cap is reached
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<void> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundMessageId,
  } = args

  try {
    const db = supabaseAdmin()

    const config = await loadAiConfig(db, accountId)
    if (!config || !config.autoReplyEnabled) return

    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select(
        'assigned_agent_id, ai_autoreply_disabled, ai_reply_count, ai_handoff_summary',
      )
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr || !conv) return

    // Who may speak? Never talk over a human or an automation that already
    // answered, but never leave the customer hanging either:
    //  - AI-owned thread: stand down only if a flow/automation replied seconds
    //    ago (they run before us, so their reply already exists). A seller's
    //    reply pauses the AI through the thread's pause flag instead.
    //  - Human-owned thread (assigned / handed off): the AI steps back in
    //    only once nobody has written for AI_HANDOFF_PATIENCE_MIN minutes.
    const owned = !!conv.assigned_agent_id || !!conv.ai_autoreply_disabled
    // Paused by a human (the seller replied, or pressed "Ambil alih"): there is
    // no handoff note, so the AI stays silent until "Kembalikan ke AI". A
    // pause the AI itself caused (handoff note present) is different — the
    // customer is waiting for a human, so the patience rule below still applies.
    if (conv.ai_autoreply_disabled && !conv.ai_handoff_summary) return
    if (owned && !aiReplyWhenOwned()) return
    const lastOut = await latestOutbound(db, conversationId)
    if (lastOut) {
      const ageMs = Date.now() - new Date(lastOut.created_at).getTime()
      if (owned) {
        if (ageMs < aiHandoffPatienceMs()) return
      } else if (
        lastOut.sender_type !== 'agent' &&
        !lastOut.ai_generated &&
        ageMs < AUTOMATION_QUIET_MS
      ) {
        // A seller's own reply is handled by the pause flag (set when they
        // send from the inbox), so "Kembalikan ke AI" is never blocked by
        // an agent message that is only minutes old.
        return
      }
    }
    const capReached =
      !owned && (conv.ai_reply_count ?? 0) >= config.autoReplyMaxPerConversation

    const messages = args.nonText
      ? []
      : await buildConversationContext(db, conversationId)
    if (!args.nonText && messages.length === 0) return

    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — skipping this inbound.`,
      )
      return
    }

    if (inboundMessageId) {
      await showTypingIndicator(db, accountId, inboundMessageId)
    }

    // Debounce: customers often send several short messages in a row.
    // Wait a moment; if a newer one arrived, its own run answers all.
    const debounce = aiDebounceMs()
    if (debounce > 0) await new Promise((r) => setTimeout(r, debounce))
    if (
      inboundMessageId &&
      (await hasNewerInbound(db, conversationId, inboundMessageId))
    ) {
      return
    }

    const open = isOpenNow(parseBusinessHours())
    const handoffT = getT('Handoff')
    const hours = parseBusinessHours()
    const holdingText = open || !hours
      ? handoffT('holding')
      : handoffT('holdingAfterHours', { time: hours.startLabel })

    // Image / voice note / file / sticker: the model only sees text, so
    // ask the customer to type instead of ignoring them.
    if (args.nonText) {
      await sendSafely({
        accountId,
        configOwnerUserId,
        conversationId,
        contactId,
        text: handoffT('askText'),
      })
      return
    }

    // Cap reached: skip the LLM entirely and hand off with a holding message.
    if (capReached) {
      await handOffToHuman({
        db,
        config,
        conversationId,
        contactId,
        accountId,
        configOwnerUserId,
        messages,
        replyCount: conv.ai_reply_count ?? 0,
        text: holdingText,
        owned,
      })
      return
    }

    // Ground the reply in the account's knowledge base (best-effort).
    const knowledge = await retrieveKnowledge(
      db,
      accountId,
      config,
      latestUserMessage(messages),
    )

    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
      afterHours: !open,
    })

    let generated: Awaited<ReturnType<typeof generateReply>>
    try {
      generated = await generateReply({ config, systemPrompt, messages })
    } catch (err) {
      // Provider down / timeout / bad key: the customer must still get an
      // answer. Send the holding message (no slot consumed, thread stays
      // on the bot so the next message can be answered normally).
      console.error('[ai auto-reply] generation failed, sending holding message:', err)
      if (
        !inboundMessageId ||
        !(await hasNewerInbound(db, conversationId, inboundMessageId))
      ) {
        await sendSafely({
          accountId,
          configOwnerUserId,
          conversationId,
          contactId,
          text: holdingText,
        })
      }
      return
    }
    const { text, handoff, usage } = generated

    // Record token spend on the account's BYO key. Fire-and-forget so it
    // never adds latency to the customer-facing send: `logAiUsage`
    // swallows its own errors, so the floating promise can't reject.
    void logAiUsage(db, {
      accountId,
      conversationId,
      mode: 'auto_reply',
      provider: config.provider,
      model: config.model,
      usage,
    })

    if (
      inboundMessageId &&
      (await hasNewerInbound(db, conversationId, inboundMessageId))
    ) {
      return
    }

    // The flag must not depend on the model remembering to emit the sentinel:
    // an explicit request for a human, a complaint, or the model promising an
    // admin follow-up all put the buyer in the admin queue. The reply itself
    // is still sent, so the buyer is never left hanging.
    const escalation = handoff ? null : detectEscalation(messages, text)

    if (handoff || escalation || !text) {
      // The model can't (or shouldn't) fully answer. The customer still
      // gets a message — the model's own text when it wrote one, else the
      // holding message — and then the thread goes to a human.
      await handOffToHuman({
        db,
        config,
        conversationId,
        contactId,
        accountId,
        configOwnerUserId,
        messages,
        replyCount: conv.ai_reply_count ?? 0,
        text: text || holdingText,
        owned,
      })
      return
    }

    // Atomically claim a reply slot: the cap check + increment happen in
    // one UPDATE, so concurrent inbounds can never overshoot the cap. If
    // another inbound just took the last slot, `claimed` is false and we
    // skip the send. (We consume a slot slightly before the send lands —
    // fail-safe: under-reply rather than over-reply.)
    // Human-owned threads aren't metered by the per-conversation cap (the
    // RPC refuses assigned/disabled threads by design).
    if (owned) {
      await sendSafely({
        accountId,
        configOwnerUserId,
        conversationId,
        contactId,
        text,
      })
      return
    }

    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_ai_reply_slot',
      {
        conversation_id: conversationId,
        max_replies: config.autoReplyMaxPerConversation,
      },
    )
    if (claimErr) {
      // A real error here (vs. losing the cap race) is almost always a
      // deploy issue — e.g. `claim_ai_reply_slot` not EXECUTE-able by the
      // service role, or the migration not applied. Log it loudly: a
      // silent return makes "auto-reply never fires" undiagnosable.
      console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
      return
    }
    if (claimed !== true) {
      // Lost the cap race or a human just took over; the thread owner /
      // newer run handles it.
      return
    }

    await engineSendText({
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      text,
      aiGenerated: true,
    })
  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
  }
}

async function hasNewerInbound(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
  inboundMessageId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return false
  return data[0].message_id !== inboundMessageId
}

/**
 * Best-effort "typing…" for the inbound we're about to answer. Swallows
 * every failure (no WhatsApp config, bad token, Meta 4xx) with a warning
 * — the indicator is cosmetic, the reply is not.
 */
async function showTypingIndicator(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  inboundMessageId: string,
): Promise<void> {
  try {
    const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
      db,
      accountId,
    )
    await sendTypingIndicator({
      phoneNumberId,
      accessToken,
      messageId: inboundMessageId,
    })
  } catch (err) {
    console.warn('[ai auto-reply] typing indicator failed (continuing):', err)
  }
}

async function sendSafely(args: {
  accountId: string
  configOwnerUserId: string
  conversationId: string
  contactId: string
  text: string
}): Promise<void> {
  try {
    await engineSendText({
      accountId: args.accountId,
      userId: args.configOwnerUserId,
      conversationId: args.conversationId,
      contactId: args.contactId,
      text: args.text,
      aiGenerated: true,
    })
  } catch (err) {
    console.error('[ai auto-reply] send failed:', err)
  }
}

/**
 * Tell the customer something, then stop the bot on this thread and route
 * it to the handoff agent (or the shared queue) with an internal note.
 * Assigning fires `on_conversation_assigned`, which notifies the agent.
 */
async function handOffToHuman(args: {
  db: ReturnType<typeof supabaseAdmin>
  config: { handoffAgentId: string | null }
  conversationId: string
  contactId: string
  accountId: string
  configOwnerUserId: string
  messages: Parameters<typeof buildHandoffSummary>[0]['messages']
  replyCount: number
  text: string
  /** Already human-owned: just talk, don't re-assign or rewrite the note. */
  owned?: boolean
}): Promise<void> {
  const { db, config, conversationId } = args
  await sendSafely(args)
  if (args.owned) return
  const summary = buildHandoffSummary({
    messages: args.messages,
    replyCount: args.replyCount,
  })
  await db
    .from('conversations')
    .update({ ai_autoreply_disabled: true, ai_handoff_summary: summary })
    .eq('id', conversationId)
  await notifyAdminsOfHandoff(db, args.accountId, conversationId, args.contactId, config.handoffAgentId)
  // Only assign when a target is configured AND the thread isn't already
  // owned — never stomp an existing human assignment.
  if (config.handoffAgentId) {
    await db
      .from('conversations')
      .update({ assigned_agent_id: config.handoffAgentId })
      .eq('id', conversationId)
      .is('assigned_agent_id', null)
  }
}

interface OutboundRow {
  sender_type: 'agent' | 'bot'
  ai_generated: boolean | null
  created_at: string
}

/** The most recent message we or a human sent on this thread (null if none / on error). */
async function latestOutbound(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
): Promise<OutboundRow | null> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, ai_generated, created_at')
    .eq('conversation_id', conversationId)
    .in('sender_type', ['agent', 'bot'])
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return null
  return data[0] as OutboundRow
}

/**
 * Put a notification in the bell of every owner/admin so nobody has to hunt
 * for the buyer the AI just handed over. (The assigned handoff agent already
 * gets the standard "assigned" notification, so they are skipped.) Best-effort.
 */
async function notifyAdminsOfHandoff(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  conversationId: string,
  contactId: string,
  handoffAgentId: string | null,
): Promise<void> {
  try {
    const [{ data: admins }, { data: contact }] = await Promise.all([
      db
        .from('profiles')
        .select('user_id')
        .eq('account_id', accountId)
        .in('account_role', ['owner', 'admin']),
      db.from('contacts').select('name, phone').eq('id', contactId).maybeSingle(),
    ])
    const recipients = (admins ?? [])
      .map((a) => a.user_id as string)
      .filter((id) => id && id !== handoffAgentId)
    if (recipients.length === 0) return
    const t = getT('Handoff')
    const name = contact?.name || contact?.phone || ''
    const { error } = await db.from('notifications').insert(
      recipients.map((user_id) => ({
        account_id: accountId,
        user_id,
        type: 'conversation_assigned',
        conversation_id: conversationId,
        contact_id: contactId,
        title: t('notifyTitle'),
        body: t('notifyBody', { name }),
      })),
    )
    if (error) console.error('[ai auto-reply] handoff notification failed:', error.message)
  } catch (err) {
    console.error('[ai auto-reply] handoff notification threw:', err)
  }
}
