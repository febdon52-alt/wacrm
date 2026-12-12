import type { ChatMessage } from './types'

/**
 * Why a buyer should be flagged for an admin even when the model did not
 * emit the handoff sentinel (an account's own prompt can forbid it, and a
 * model can promise "admin akan segera membantu" without flagging anything).
 * Decided in code so the flag never depends on the model's mood.
 */
export type EscalationReason =
  | 'asked_for_human'
  | 'complaint'
  | 'promised_admin'

const HUMAN_TARGET =
  /\b(admin|cs|customer\s*service|customer\s*care|operator|petugas|staf|staff|manusia|orang\s*(asli|beneran|sungguhan)|penjual|pemilik|owner|manager|manajer|human|agent|person)\b/
const WANT_VERB =
  /\b(bicara|berbicara|ngomong|ngobrol|hubungi|menghubungi|telepon|telpon|nelpon|telp|minta|mau|ingin|pengen|pingin|butuh|panggil|panggilkan|sambung|sambungkan|konek|connect|tanya|speak|talk|chat|contact|need|want|call)\b/
const NOT_A_BOT =
  /\b(bukan|jangan)\s+(bot|robot)\b|\b(kamu|anda|lu|kau)\s+(bot|robot)\b|\b(bot|robot)\s+(ya|kah|bukan)\b/
const COMPLAINT =
  /\b(komplain|complain|complaint|keluhan|kecewa|mengecewakan|penipu|penipuan|tipu|menipu|scam|refund|retur|pengembalian\s+dana|uang\s+(saya\s+)?kembali|salah\s+kirim|rusak|belum\s+sampai|tidak\s+sampai|ga\s+sampai|gak\s+sampai|nggak\s+sampai|lapor|melapor|polisi|marah)\b/
const PROMISED_ADMIN =
  /\b(admin|tim|cs|petugas)\b[^.!?\n]{0,40}\b(akan\s+(segera\s+)?(membantu|menghubungi|membalas|menindaklanjuti|follow\s*up)|segera\s+(membantu|menghubungi|membalas))/

/** Consecutive customer messages at the end of the thread (newest turn). */
export function trailingCustomerText(messages: ChatMessage[]): string {
  const parts: string[] = []
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') break
    parts.unshift(messages[i].content)
  }
  return parts.join('\n')
}

export function detectEscalation(
  messages: ChatMessage[],
  replyText: string,
): EscalationReason | null {
  const said = trailingCustomerText(messages).toLowerCase()
  if (said) {
    if (NOT_A_BOT.test(said)) return 'asked_for_human'
    if (HUMAN_TARGET.test(said) && WANT_VERB.test(said)) return 'asked_for_human'
    if (COMPLAINT.test(said)) return 'complaint'
  }
  if (PROMISED_ADMIN.test(replyText.toLowerCase())) return 'promised_admin'
  return null
}
