import { describe, it, expect } from 'vitest'
import {
  resumoRecebimentos, resumoDespesasColaborador, recebidoEm, competenciasRecentes, textoConvite, linkWhatsApp,
  convidarColaborador, registrarRepasse, naturezaSugerida, comissaoDoAtendimento,
} from '../src/lib/colaborador.js'
import { comissoes } from '../src/lib/relatorios.js'
import { lerRetornoAuth } from '../src/lib/retornoAuth.js'
import { criarBanco } from './fakeSupabase.js'

const MES = '2026-11-01'
const agora = new Date('2026-11-20T12:00:00-03:00')

describe('recebimentos do colaborador', () => {
  const atendimentos = [
    { id: 'a1', inicio: '2026-11-05T13:00:00Z', status: 'concluido', valor: 50, comissao_pct: 40 },
    { id: 'a2', inicio: '2026-11-06T13:00:00Z', status: 'concluido', valor: 80, comissao_pct: 30 }, // % mudou no meio do mes
    { id: 'a3', inicio: '2026-11-07T13:00:00Z', status: 'faltou', valor: 50, comissao_pct: null },
    { id: 'a4', inicio: '2026-11-25T13:00:00Z', status: 'confirmado', valor: 50, comissao_pct: 40 },
    { id: 'a5', inicio: '2026-11-10T13:00:00Z', status: 'confirmado', valor: 50, comissao_pct: 40 }, // passado sem concluir: nao e "previsto"
  ]
  const repasses = [
    { id: 'r1', competencia: MES, data: '2026-11-15', valor: 20 },
    { id: 'r2', competencia: MES, data: '2026-12-02', valor: 10 },
    { id: 'r3', competencia: '2026-10-01', data: '2026-11-03', valor: 99 },
  ]

  it('comissao usa a % congelada em cada atendimento; repasse conta pela competencia', () => {
    const r = resumoRecebimentos({ atendimentos, repasses, mes: MES, agora })
    expect(r.concluidos.map((a) => a.id)).toEqual(['a1', 'a2'])
    expect(r.faturamento).toBe(130)
    expect(r.comissaoMes).toBe(44) // 20 + 24
    expect(r.repassadoMes).toBe(30) // r1 + r2 (competencia de novembro), r3 e de outubro
    expect(r.pendenteMes).toBe(14)
    expect(r.repassesMes.map((x) => x.id)).toEqual(['r2', 'r1']) // mais recente primeiro
    expect(r.previstos).toBe(1)
    expect(r.comissaoPrevista).toBe(20)
    expect(r.faltas).toBe(1)
  })

  it('sem % congelada, cai na % atual informada', () => {
    expect(comissaoDoAtendimento({ valor: 100, comissao_pct: null }, 35)).toBe(35)
    expect(comissaoDoAtendimento({ valor: 100, comissao_pct: 0 }, 35)).toBe(0) // zero congelado vale
  })

  it('relatorio de comissoes do dono usa a mesma regra (taxa efetiva quando a % muda no mes)', () => {
    const [c] = comissoes(
      [{ profissional_id: 'p', status: 'concluido', valor: 50, comissao_pct: 40 }, { profissional_id: 'p', status: 'concluido', valor: 50, comissao_pct: 30 }],
      [{ id: 'p', nome: 'Caique', comissao_pct: 30 }],
    )
    expect(c.comissao).toBe(35)
    expect(c.pct).toBe(35)
  })
})

describe('despesas privadas', () => {
  it('separa trabalho de pessoal e mostra o que sobrou do que foi recebido no mes (caixa)', () => {
    const d = [
      { descricao: 'DAS', categoria: 'Impostos (DAS/MEI)', natureza: 'profissional', valor: 75.9 },
      { descricao: 'Navalha', categoria: 'Material e ferramentas', natureza: 'profissional', valor: 24.1 },
      { descricao: 'Mercado', categoria: 'Alimentação', natureza: 'pessoal', valor: 200 },
    ]
    const recebido = recebidoEm([{ data: '2026-11-15', valor: 1000 }, { data: '2026-12-01', valor: 500 }], MES)
    expect(recebido).toBe(1000)
    const r = resumoDespesasColaborador(d, recebido)
    expect(r).toMatchObject({ total: 300, trabalho: 100, pessoal: 200, recebido: 1000, liquidoTrabalho: 900, sobra: 700 })
    expect(r.categorias[0]).toEqual({ nome: 'Alimentação', valor: 200 })
  })

  it('natureza sugerida pela categoria', () => {
    expect(naturezaSugerida('Impostos (DAS/MEI)')).toBe('profissional')
    expect(naturezaSugerida('Lazer')).toBe('pessoal')
    expect(naturezaSugerida('qualquer')).toBe('pessoal')
  })
})

describe('convite e repasse (lado do dono)', () => {
  it('competencias: mes atual e anteriores', () => {
    const c = competenciasRecentes('2026-01-15', 3)
    expect(c.map((x) => x.valor)).toEqual(['2026-01-01', '2025-12-01', '2025-11-01'])
  })

  it('texto do convite para o WhatsApp leva o link e explica o que o barbeiro ve', () => {
    const t = textoConvite({ barbearia: 'Poste Vermelho', nome: 'Caique Souza', link: 'https://x/verify?t=1' })
    expect(t).toMatch(/^Olá, Caique!/)
    expect(t).toMatch(/Poste Vermelho/)
    expect(t).toMatch(/só você vê/)
    expect(t.endsWith('https://x/verify?t=1')).toBe(true)
    expect(linkWhatsApp('a b&c')).toBe('https://wa.me/?text=a%20b%26c')
  })

  it('convidarColaborador: devolve link no sucesso e a mensagem da funcao no erro', async () => {
    const ok = criarBanco({}, { funcoes: { 'convidar-colaborador': async () => ({ data: { novo: true, link: 'L', email: 'c@g.com' }, error: null }) } })
    expect(await convidarColaborador(ok.sb, { profissionalId: 'p', email: 'c@g.com', retorno: 'r' })).toEqual({ ok: true, novo: true, link: 'L', email: 'c@g.com' })
    expect(ok.log.at(-1)).toEqual({ funcao: 'convidar-colaborador', body: { profissional_id: 'p', email: 'c@g.com', retorno: 'r' } })

    const erro = criarBanco({}, { funcoes: { 'convidar-colaborador': async () => ({ data: null, error: { context: { json: async () => ({ mensagem: 'Esse é o seu e-mail.' }) } } }) } })
    expect(await convidarColaborador(erro.sb, { profissionalId: 'p', email: 'x' })).toEqual({ ok: false, mensagem: 'Esse é o seu e-mail.' })
  })

  it('registrarRepasse: valida o valor e chama a funcao do banco com os parametros certos', async () => {
    const b = criarBanco({}, { rpc: { registrar_repasse: async () => ({ data: 'r1', error: null }) } })
    expect(await registrarRepasse(b.sb, { barbeariaId: 'B', profissionalId: 'p', valor: 0 })).toMatch(/maior que zero/)
    expect(await registrarRepasse(b.sb, { barbeariaId: 'B', profissionalId: 'p', competencia: MES, data: '2026-12-02', valor: 150, forma: 'pix', observacao: null })).toBeNull()
    expect(b.log.at(-1)).toEqual({ rpc: 'registrar_repasse', args: { p_barbearia: 'B', p_profissional: 'p', p_competencia: MES, p_data: '2026-12-02', p_valor: 150, p_forma: 'pix', p_observacao: null } })
  })

  it('link de convite vira a tela "crie sua senha"', () => {
    expect(lerRetornoAuth('#access_token=abc&refresh_token=r&type=invite')).toEqual({ tipo: 'convite' })
  })
})
