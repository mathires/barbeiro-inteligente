// @vitest-environment jsdom
// Acesso do colaborador: tela Profissionais (dono) e area do barbeiro (recebimentos e despesas privadas).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { criarBanco } from './fakeSupabase.js'
import { hojeISO, inicioDoMes } from '../src/lib/formato.js'

const h = vi.hoisted(() => ({ sb: null }))
vi.mock('../src/lib/supabase.js', () => ({
  supabase: {
    from: (t) => h.sb.from(t),
    rpc: (n, a) => h.sb.rpc(n, a),
    functions: { invoke: (n, o) => h.sb.functions.invoke(n, o) },
    auth: { signOut: vi.fn() },
  },
  configurado: true,
}))

import Profissionais from '../src/pages/Profissionais.jsx'
import PainelColaborador from '../src/pages/PainelColaborador.jsx'

const B = 'B1'
const MES = inicioDoMes(hojeISO())
let banco

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  window.location.hash = ''
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('Profissionais (dono): acesso e repasse', () => {
  beforeEach(() => {
    banco = criarBanco({
      profissionais: [
        { id: 'p1', barbearia_id: B, nome: 'Caique', comissao_pct: 40, ativo: true, usuario_id: null, acesso_email: null },
        { id: 'p2', barbearia_id: B, nome: 'Guilherme', comissao_pct: 50, ativo: true, usuario_id: 'u2', acesso_email: 'gui@gmail.com' },
      ],
      agendamentos: [],
    }, {
      rpc: {
        saldos_comissao: async () => ({ data: [{ profissional_id: 'p1', barbearia_id: B, comissao_total: 300, repassado_total: 100, saldo: 200 }], error: null }),
        registrar_repasse: async () => ({ data: 'r1', error: null }),
      },
      funcoes: {
        'convidar-colaborador': async (body) => ({ data: { novo: true, link: 'https://sb/verify?token=t', email: body.email }, error: null }),
      },
    })
    h.sb = banco.sb
  })

  it('mostra o saldo a pagar e o estado do acesso de cada barbeiro', async () => {
    render(<Profissionais barbeariaId={B} barbeariaNome="Poste" />)
    expect((await screen.findByLabelText('A pagar para Caique')).textContent).toMatch(/200,00/)
    const caique = screen.getByText('Caique').closest('article')
    expect(within(caique).getByText('Sem acesso')).toBeTruthy()
    const gui = screen.getByText('Guilherme').closest('article')
    expect(within(gui).getByText('Liberado')).toBeTruthy()
    expect(within(gui).getByText('gui@gmail.com')).toBeTruthy()
  })

  it('dar acesso: chama a funcao de convite e oferece envio pelo WhatsApp', async () => {
    const u = userEvent.setup()
    render(<Profissionais barbeariaId={B} barbeariaNome="Poste" />)
    await u.click(await screen.findByRole('button', { name: 'Dar acesso ao app para Caique' }))
    await u.type(screen.getByLabelText('E-mail do barbeiro'), 'invalido')
    await u.click(screen.getByRole('button', { name: 'Liberar acesso' }))
    expect(screen.getByRole('alert').textContent).toMatch(/e-mail válido/)

    await u.clear(screen.getByLabelText('E-mail do barbeiro'))
    await u.type(screen.getByLabelText('E-mail do barbeiro'), 'Caique@Gmail.com')
    await u.click(screen.getByRole('button', { name: 'Liberar acesso' }))
    expect(await screen.findByText(/Acesso liberado para/)).toBeTruthy()
    const convite = banco.log.find((l) => l.funcao === 'convidar-colaborador')
    expect(convite.body).toMatchObject({ profissional_id: 'p1', email: 'caique@gmail.com' })
    const wa = screen.getByRole('link', { name: /Enviar no WhatsApp/ })
    expect(decodeURIComponent(wa.getAttribute('href'))).toMatch(/^https:\/\/wa\.me\/\?text=Olá, Caique!.*Poste.*https:\/\/sb\/verify\?token=t$/s)
  })

  it('registrar repasse: sugere o saldo e chama registrar_repasse', async () => {
    const u = userEvent.setup()
    render(<Profissionais barbeariaId={B} barbeariaNome="Poste" />)
    await screen.findByLabelText('A pagar para Caique')
    await u.click(screen.getByRole('button', { name: 'Registrar repasse para Caique' }))
    expect(screen.getByLabelText(/Valor pago/).value).toBe('200')
    await u.click(screen.getByRole('button', { name: 'Registrar repasse' }))
    const chamada = banco.log.find((l) => l.rpc === 'registrar_repasse')
    expect(chamada.args).toMatchObject({ p_barbearia: B, p_profissional: 'p1', p_competencia: MES, p_valor: 200, p_forma: 'pix', p_data: hojeISO() })
    expect(await screen.findByText(/categoria Comissões/)).toBeTruthy()
  })

  it('remover acesso limpa o vinculo', async () => {
    const u = userEvent.setup()
    render(<Profissionais barbeariaId={B} barbeariaNome="Poste" />)
    await u.click(await screen.findByRole('button', { name: 'Remover acesso de Guilherme' }))
    await waitFor(() => expect(banco.tabelas.profissionais.find((p) => p.id === 'p2').usuario_id).toBeNull())
    expect(banco.tabelas.profissionais.find((p) => p.id === 'p2').acesso_email).toBeNull()
  })
})

describe('Area do colaborador', () => {
  const vinculos = [{ profissional_id: 'p1', profissional_nome: 'Caique', barbearia_id: B, barbearia_nome: 'Poste Vermelho', comissao_pct: 40, ativo: true }]
  const noMes = (dia, h = '13:00') => new Date(`${MES.slice(0, 8)}${String(dia).padStart(2, '0')}T${h}:00-03:00`).toISOString()

  beforeEach(() => {
    banco = criarBanco({
      repasses: [{ id: 'r1', profissional_id: 'p1', competencia: MES, data: `${MES.slice(0, 8)}02`, valor: 15, forma_pagamento: 'pix', observacao: 'adiantamento' }],
      despesas_colaborador: [],
    }, {
      rpc: {
        meus_atendimentos: async () => ({
          data: [
            { id: 'a1', profissional_id: 'p1', inicio: noMes(1), servico: 'Corte', cliente: 'João', status: 'concluido', valor: 50, comissao_pct: 40 },
            { id: 'a2', profissional_id: 'p1', inicio: noMes(1, '15:00'), servico: 'Barba', cliente: null, status: 'concluido', valor: 30, comissao_pct: 50 },
          ],
          error: null,
        }),
        saldos_comissao: async () => ({ data: [{ profissional_id: 'p1', saldo: 120 }], error: null }),
      },
    })
    h.sb = banco.sb
  })

  it('recebimentos: comissao do mes, repasses e saldo a receber, sem telefone de cliente', async () => {
    render(<PainelColaborador nome="Caique Souza" vinculos={vinculos} />)
    expect(await screen.findByRole('heading', { name: 'Meus recebimentos' })).toBeTruthy()
    expect(await screen.findByText(/Olá, Caique\. Poste Vermelho/)).toBeTruthy()
    const kpi = (r) => screen.getByText(r).parentElement.textContent
    await waitFor(() => expect(kpi(/^Comissão de/)).toMatch(/35,00/)) // 50x40% + 30x50%
    expect(kpi('Já recebido do mês')).toMatch(/15,00/)
    expect(kpi('A receber (total)')).toMatch(/120,00/)
    expect(screen.getByText('Corte')).toBeTruthy()
    expect(screen.getByText(/· João/)).toBeTruthy()
    expect(screen.getByText(/adiantamento/)).toBeTruthy()
    // Nao ha telas do dono para o colaborador
    expect(screen.queryByRole('link', { name: /Clientes|Agenda|Receitas/ })).toBeNull()
  })

  it('despesas privadas: grava sem usuario_id (o banco usa o login) e a natureza vem da categoria', async () => {
    window.location.hash = '#/minhas-despesas'
    const u = userEvent.setup()
    render(<PainelColaborador nome="Caique" vinculos={vinculos} />)
    expect(await screen.findByRole('heading', { name: 'Minhas despesas' })).toBeTruthy()
    expect(screen.getByText(/Só você vê/)).toBeTruthy()
    await u.click(screen.getByRole('button', { name: 'Nova despesa' }))
    await u.type(screen.getByLabelText('Descrição'), 'DAS')
    await u.selectOptions(screen.getByLabelText('Categoria'), 'Impostos (DAS/MEI)')
    await u.type(screen.getByLabelText(/Valor/), '75,90')
    await u.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(banco.tabelas.despesas_colaborador).toHaveLength(1))
    const d = banco.tabelas.despesas_colaborador[0]
    expect(d).toMatchObject({ descricao: 'DAS', categoria: 'Impostos (DAS/MEI)', natureza: 'profissional', valor: 75.9 })
    expect(d.usuario_id).toBeUndefined()
    expect(await screen.findByText('Do trabalho')).toBeTruthy()
  })
})
