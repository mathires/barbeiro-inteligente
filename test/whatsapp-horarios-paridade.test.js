// A Edge Function do WhatsApp tem uma COPIA do calculo de horarios da pagina publica
// (supabase/functions/whatsapp-webhook/horarios.js). Este teste garante que as duas continuam iguais.
import { describe, it, expect } from 'vitest'
import * as copia from '../supabase/functions/whatsapp-webhook/horarios.js'
import * as original from '../src/lib/agendaPublica.js'

const CONFIGS = [
  { fuso: 'America/Sao_Paulo', abertura: '09:00', fechamento: '20:00', horarios: null, passo_min: 30, dias_atendimento: [1, 2, 3, 4, 5, 6], antecedencia_min: 60, janela_dias: 30 },
  { fuso: 'America/Sao_Paulo', abertura: '08:00', fechamento: '19:00', horarios: { 0: { abre: '09:00', fecha: '13:00' }, 6: { abre: '08:15', fecha: '14:00' } }, passo_min: 15, dias_atendimento: [0, 1, 2, 3, 4, 5, 6], antecedencia_min: 120, janela_dias: 7 },
  { fuso: 'America/Manaus', abertura: '10:00', fechamento: '18:00', horarios: { 2: { abre: '13:00', fecha: '21:00' } }, passo_min: 20, dias_atendimento: [2, 4, 6], antecedencia_min: 0, janela_dias: 60 },
]
const PROFS = [{ id: 'p1' }, { id: 'p2' }]
const OCUPACAO = [
  { profissional_id: 'p1', inicio: '2026-12-05T13:00:00Z', fim: '2026-12-05T14:00:00Z' },
  { profissional_id: 'p2', inicio: '2026-12-05T13:30:00Z', fim: '2026-12-05T14:00:00Z' },
]
const AGORAS = [new Date('2026-12-04T15:00:00Z'), new Date('2026-12-05T02:59:00Z'), new Date('2026-12-05T12:10:00Z')]
const DIAS = ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-08', '2027-01-15']

describe('paridade dos horários (página pública x robô)', () => {
  it('horariosReais devolve o mesmo resultado', () => {
    for (const config of CONFIGS) for (const agora of AGORAS) for (const dia of DIAS) for (const profissionalId of ['qualquer', 'p1', 'p2']) for (const duracao_min of [15, 30, 60]) {
      const args = { config, servico: { duracao_min }, profissionais: PROFS, profissionalId, dia, ocupacao: OCUPACAO, agora }
      expect(copia.horariosReais(args)).toEqual(original.horariosReais(args))
    }
  })
  it('funções auxiliares iguais', () => {
    for (const config of CONFIGS) expect(copia.descricaoExpediente(config)).toEqual(original.descricaoExpediente(config))
    for (const a of AGORAS) for (const f of ['America/Sao_Paulo', 'America/Manaus']) {
      expect(copia.hojeNoFuso(a, f)).toBe(original.hojeNoFuso(a, f))
      expect(copia.partesNoFuso(a.toISOString(), f)).toEqual(original.partesNoFuso(a.toISOString(), f))
    }
    for (const d of DIAS) {
      expect(copia.diaDaSemana(d)).toBe(original.diaDaSemana(d))
      expect(copia.instanteNoFuso(d, '10:30')).toBe(original.instanteNoFuso(d, '10:30'))
    }
    expect(copia.somarDias('2026-12-30', 3)).toBe('2027-01-02')
    expect(copia.somarDias('2027-02-27', 2)).toBe('2027-03-01')
  })
})
