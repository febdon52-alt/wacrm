import { describe, it, expect } from 'vitest'
import { detectEscalation } from './escalation'

const u = (content: string) => [{ role: 'user' as const, content }]

describe('detectEscalation', () => {
  it.each([
    'saya mau bicara dengan admin',
    'Mau ngomong sama CS dong',
    'hubungi saya, minta customer service',
    'saya ingin bicara dengan manusia',
    'kamu bot ya? bukan bot dong',
    'I want to talk to a human',
  ])('flags a request for a human: %s', (text) => {
    expect(detectEscalation(u(text), 'Baik Kak')).toBe('asked_for_human')
  })

  it.each([
    'saya mau komplain, barang rusak',
    'pesanan belum sampai, saya kecewa',
    'minta refund',
  ])('flags a complaint: %s', (text) => {
    expect(detectEscalation(u(text), 'Mohon maaf Kak')).toBe('complaint')
  })

  it('flags a reply that promises an admin follow-up', () => {
    expect(
      detectEscalation(u('ada ongkir ke Medan?'), 'Baik Kak, admin Tokder akan segera membantu Kakak ya.'),
    ).toBe('promised_admin')
  })

  it.each([
    'halo kak',
    'saya cari master',
    'harga benih cabe rawit berapa',
    'saya mau utang',
    'admin',
  ])('does not flag ordinary messages: %s', (text) => {
    expect(detectEscalation(u(text), 'Halo Kak! Ada yang bisa dibantu?')).toBeNull()
  })

  it('looks only at the newest customer turn', () => {
    const msgs = [
      { role: 'user' as const, content: 'mau bicara dengan admin' },
      { role: 'assistant' as const, content: 'Baik' },
      { role: 'user' as const, content: 'oke makasih, harga berapa?' },
    ]
    expect(detectEscalation(msgs, 'Rp 50.000')).toBeNull()
  })
})
