import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { useRota } from '../hooks/useRota.js'
import { alternarTema } from '../hooks/useTema.js'
import { lerCache, gravarCache } from '../lib/cache.js'
import { Marca } from '../components/Layout.jsx'
import Icone from '../components/Icone.jsx'
import Modal from '../components/Modal.jsx'
import ModalAlterarSenha from '../components/ModalAlterarSenha.jsx'
import { FormularioModal } from '../components/Formulario.jsx'
import { Cabecalho, BotaoNovo, Kpi, NavegadorMes, Aviso, Avatar, Chips, Pill } from '../components/ui.jsx'
import { moeda, dataBR, hojeISO, inicioDoMes, somarMeses, nomeDoMesISO } from '../lib/formato.js'
import { rotuloForma } from '../lib/operacoes.js'
import { mensagemDeErro } from '../lib/campos.js'
import {
  resumoRecebimentos, resumoDespesasColaborador, recebidoEm, comissaoDoAtendimento, pctDoAtendimento,
  CATEGORIAS_COLABORADOR, NATUREZAS, naturezaSugerida, rotuloNatureza,
} from '../lib/colaborador.js'

/*
 * Area do colaborador (barbeiro). Somente leitura do que e dele na barbearia + despesas privadas.
 * A seguranca vem do banco: as funcoes meus_atendimentos / saldos_comissao filtram pelo login,
 * repasses tem RLS de leitura so do proprio profissional e despesas_colaborador so do proprio usuario.
 */
const TELAS = [
  { rota: 'recebimentos', rotulo: 'Recebimentos', ic: 'up' },
  { rota: 'minhas-despesas', rotulo: 'Despesas', ic: 'down' },
]
const sair = () => supabase.auth.signOut()
const hora = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
const diaMes = (iso) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })

export default function PainelColaborador({ nome, vinculos }) {
  const rotaHash = useRota('recebimentos')
  const rota = TELAS.some((t) => t.rota === rotaHash) ? rotaHash : 'recebimentos'
  const [conta, setConta] = useState(false)
  const [alterarSenha, setAlterarSenha] = useState(false)
  const [vinculoId, setVinculoId] = useState(vinculos[0].profissional_id)
  const vinculo = vinculos.find((v) => v.profissional_id === vinculoId) ?? vinculos[0]
  const barbearias = vinculos.map((v) => v.barbearia_nome).join(' · ')

  useEffect(() => { document.documentElement.scrollTop = 0; document.body.scrollTop = 0 }, [rota])

  return (
    <div className="app">
      <aside className="side" aria-label="Menu principal">
        <div className="side-brand"><span className="pole logo-pole" aria-hidden="true" /><span className="brandname">Barbeiro<br />Inteligente</span></div>
        <nav className="side-nav">
          {TELAS.map((t) => (
            <a key={t.rota} href={`#/${t.rota}`} className="ni" aria-current={rota === t.rota ? 'page' : undefined}><Icone nome={t.ic} /><span>{t.rotulo}</span></a>
          ))}
        </nav>
        <div className="side-foot">
          <div className="shopcard"><Avatar nome={nome} grande /><div><b>{nome}</b><small>Colaborador · {barbearias}</small></div></div>
          <button className="logout" onClick={() => setAlterarSenha(true)}><Icone nome="key" /><span>Alterar senha</span></button>
          <button className="logout" onClick={sair}><Icone nome="out" /><span>Sair</span></button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar-in">
            <div className="tb-brand"><Marca /></div>
            <div className="tb-shop"><span className="dot" /><b>{nome}</b><small>Colaborador · {barbearias}</small></div>
            <div className="tb-actions">
              <button className="icon-btn" onClick={alternarTema} aria-label="Alternar tema claro e escuro"><Icone nome="theme" /></button>
            </div>
          </div>
        </header>
        <div className="content">
          {rota === 'recebimentos'
            ? <Recebimentos nome={nome} vinculos={vinculos} vinculo={vinculo} onTrocar={setVinculoId} />
            : <MinhasDespesas />}
        </div>
      </div>

      <nav className="bottomnav b3" aria-label="Menu principal">
        {TELAS.map((t) => (
          <a key={t.rota} href={`#/${t.rota}`} className="bn" aria-current={rota === t.rota ? 'page' : undefined}><Icone nome={t.ic} tam={22} /><span>{t.rotulo}</span></a>
        ))}
        <button type="button" className="bn" aria-haspopup="dialog" onClick={() => setConta(true)}><Icone nome="menu" tam={22} /><span>Conta</span></button>
      </nav>

      {conta && (
        <Modal titulo="Sua conta" onFechar={() => setConta(false)}>
          <div className="frm">
            <p className="muted"><b>{nome}</b> · Colaborador em {barbearias}</p>
            <button type="button" className="btn ghost block" onClick={() => { setConta(false); setAlterarSenha(true) }}><Icone nome="key" tam={18} /><span>Alterar senha</span></button>
            <button type="button" className="btn ghost block" onClick={sair}><Icone nome="out" tam={18} /><span>Sair</span></button>
          </div>
        </Modal>
      )}
      {alterarSenha && <ModalAlterarSenha onFechar={() => setAlterarSenha(false)} />}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
function Recebimentos({ nome, vinculos, vinculo, onTrocar }) {
  const [mes, setMes] = useState(() => inicioDoMes(hojeISO()))
  const chave = `colab|rec|${vinculo.profissional_id}|${mes}`
  const [dados, setDados] = useState(() => lerCache(chave) ?? null)
  const [erro, setErro] = useState('')

  const carregar = useCallback(async () => {
    const c = lerCache(chave)
    if (c) setDados(c)
    const [a, r, s] = await Promise.all([
      supabase.rpc('meus_atendimentos', { p_de: mes, p_ate: somarMeses(mes, 1) }),
      supabase.from('repasses').select('id, profissional_id, competencia, data, valor, forma_pagamento, observacao')
        .eq('profissional_id', vinculo.profissional_id).order('data', { ascending: false }),
      supabase.rpc('saldos_comissao'),
    ])
    if (a.error || r.error) { setErro('Não foi possível carregar seus recebimentos. Tente de novo.'); setDados((d) => d ?? { atendimentos: [], repasses: [], saldo: null }); return }
    setErro('')
    const saldo = (s.data ?? []).find((x) => x.profissional_id === vinculo.profissional_id) ?? null
    setDados(gravarCache(chave, {
      atendimentos: (a.data ?? []).filter((x) => x.profissional_id === vinculo.profissional_id),
      repasses: r.data ?? [],
      saldo,
    }))
  }, [chave, mes, vinculo.profissional_id])

  useEffect(() => { carregar() }, [carregar])

  const res = useMemo(() => dados && resumoRecebimentos({ atendimentos: dados.atendimentos, repasses: dados.repasses, mes }), [dados, mes])
  const primeiro = String(nome).split(/\s+/)[0]
  const pctAtual = String(Number(vinculo.comissao_pct)).replace('.', ',')

  return (
    <div className="wrap">
      <Cabecalho titulo="Meus recebimentos" sub={`Olá, ${primeiro}. ${vinculo.barbearia_nome} · comissão atual de ${pctAtual}%`} />
      {vinculos.length > 1 && (
        <Chips rotulo="Barbearia" valor={vinculo.profissional_id} onChange={onTrocar}
          opcoes={vinculos.map((v) => ({ valor: v.profissional_id, rotulo: v.barbearia_nome }))} />
      )}
      <NavegadorMes mes={mes} onChange={setMes} />
      <Aviso erro={erro} />

      {!res ? (
        <div role="status" aria-label="Carregando" style={{ display: 'grid', gap: 12 }}><div className="sk" style={{ height: 96 }} /><div className="sk" style={{ height: 220 }} /></div>
      ) : (
        <>
          <div className="kpis">
            <Kpi tipo="pos" rotulo={`Comissão de ${nomeDoMesISO(mes).split(' ')[0]}`} valor={moeda(res.comissaoMes)} nota={`${res.concluidos.length} atendimento${res.concluidos.length === 1 ? '' : 's'} · ${moeda(res.faturamento)} em serviços`} />
            <Kpi rotulo="Já recebido do mês" valor={moeda(res.repassadoMes)} nota={res.pendenteMes > 0 ? `Falta ${moeda(res.pendenteMes)} deste mês` : 'Mês quitado'} />
            <Kpi tipo="warn" rotulo="A receber (total)" valor={moeda(dados.saldo?.saldo ?? 0)} nota="Todos os meses, já descontados os repasses" />
          </div>
          {res.previstos > 0 && (
            <p className="tip">Você ainda tem {res.previstos} atendimento{res.previstos === 1 ? '' : 's'} marcado{res.previstos === 1 ? '' : 's'} neste mês: até {moeda(res.comissaoPrevista)} a mais de comissão se forem concluídos.</p>
          )}

          <div className="two" style={{ alignItems: 'start' }}>
            <section className="card" style={{ overflow: 'hidden' }}>
              <div className="grp"><span>Atendimentos concluídos</span><span>{moeda(res.comissaoMes)}</span></div>
              <ul className="list">
                {res.concluidos.map((a) => (
                  <li key={a.id}>
                    <div className="main"><b>{a.servico}</b><small>{diaMes(a.inicio)} às {hora(a.inicio)}{a.cliente ? ` · ${a.cliente}` : ''}</small></div>
                    <div className="tail">
                      <span className="amt pos">+ {moeda(comissaoDoAtendimento(a))}</span>
                      <small className="muted">{String(pctDoAtendimento(a)).replace('.', ',')}% de {moeda(a.valor)}</small>
                    </div>
                  </li>
                ))}
                {res.concluidos.length === 0 && <li className="muted">Nenhum atendimento concluído neste mês.</li>}
              </ul>
            </section>
            <section className="card" style={{ overflow: 'hidden' }}>
              <div className="grp"><span>Repasses referentes ao mês</span><span>{moeda(res.repassadoMes)}</span></div>
              <ul className="list">
                {res.repassesMes.map((r) => (
                  <li key={r.id}>
                    <div className="main"><b>Pago em {dataBR(r.data)}</b><small>{rotuloForma(r.forma_pagamento)}{r.observacao ? ` · ${r.observacao}` : ''}</small></div>
                    <div className="tail"><span className="amt">{moeda(r.valor)}</span></div>
                  </li>
                ))}
                {res.repassesMes.length === 0 && <li className="muted">Nenhum repasse registrado para este mês.</li>}
              </ul>
              {res.faltas > 0 && <div className="card-b"><small className="muted">{res.faltas} falta{res.faltas === 1 ? '' : 's'} de cliente no mês (não geram comissão).</small></div>}
            </section>
          </div>
          <p className="muted" style={{ fontSize: 13 }}>
            A comissão é calculada sobre os atendimentos concluídos, com a % que valia no dia. Os repasses são registrados pela barbearia.
            Viu algo diferente do combinado? Fale com o dono da barbearia.
          </p>
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
const camposDespesa = [
  { chave: 'descricao', rotulo: 'Descrição', tipo: 'texto', obrigatorio: true, dica: 'Ex.: DAS de dezembro' },
  { chave: 'categoria', rotulo: 'Categoria', tipo: 'selecao', obrigatorio: true, lista: CATEGORIAS_COLABORADOR.map((c) => ({ valor: c.valor, rotulo: c.valor })) },
  { chave: 'natureza', rotulo: 'Tipo de gasto', tipo: 'selecao', vazio: 'Automático (pela categoria)', lista: NATUREZAS },
  { chave: 'valor', rotulo: 'Valor (R$)', tipo: 'moeda', obrigatorio: true, min: 0.01 },
  { chave: 'data', rotulo: 'Data', tipo: 'data', obrigatorio: true, padrao: hojeISO },
]

function MinhasDespesas() {
  const [mes, setMes] = useState(() => inicioDoMes(hojeISO()))
  const chave = `colab|desp|${mes}`
  const [dados, setDados] = useState(() => lerCache(chave) ?? null)
  const [erro, setErro] = useState('')
  const [aviso, setAviso] = useState('')
  const [editando, setEditando] = useState(null)

  const carregar = useCallback(async () => {
    const c = lerCache(chave)
    if (c) setDados(c)
    const ate = somarMeses(mes, 1)
    const [d, r] = await Promise.all([
      supabase.from('despesas_colaborador').select('*').gte('data', mes).lt('data', ate).order('data', { ascending: false }),
      supabase.from('repasses').select('data, valor').gte('data', mes).lt('data', ate),
    ])
    if (d.error) { setErro('Não foi possível carregar suas despesas.'); setDados((x) => x ?? { despesas: [], repasses: [] }); return }
    setErro('')
    setDados(gravarCache(chave, { despesas: d.data ?? [], repasses: r.error ? [] : r.data ?? [] }))
  }, [chave, mes])
  useEffect(() => { carregar() }, [carregar])

  async function gravar(linha, original) {
    const registro = { ...linha, natureza: linha.natureza || naturezaSugerida(linha.categoria) }
    const { error } = original
      ? await supabase.from('despesas_colaborador').update(registro).eq('id', original.id)
      : await supabase.from('despesas_colaborador').insert(registro) // usuario_id vem do login (padrao do banco)
    return error ? mensagemDeErro(error) : null
  }
  async function excluir(d) {
    if (!window.confirm(`Excluir "${d.descricao}"?`)) return
    const { error } = await supabase.from('despesas_colaborador').delete().eq('id', d.id)
    if (error) setErro(mensagemDeErro(error, 'excluir'))
    else { setAviso(`"${d.descricao}" excluída.`); carregar() }
  }

  const despesas = dados?.despesas ?? []
  const res = useMemo(() => resumoDespesasColaborador(despesas, recebidoEm(dados?.repasses ?? [], mes)), [despesas, dados, mes])

  return (
    <div className="wrap">
      <Cabecalho titulo="Minhas despesas" sub="Só você vê. A barbearia não tem acesso." acoes={<BotaoNovo rotulo="Nova despesa" onClick={() => setEditando('novo')} />} />
      <NavegadorMes mes={mes} onChange={setMes} />
      <Aviso erro={erro} info={aviso} />

      <div className="kpis">
        <Kpi tipo="neg" rotulo="Gastos do mês" valor={moeda(res.total)} nota={`${moeda(res.trabalho)} do trabalho · ${moeda(res.pessoal)} pessoais`} />
        <Kpi tipo="pos" rotulo="Recebido no mês" valor={moeda(res.recebido)} nota="Repasses pagos neste mês" />
        <Kpi tipo={res.sobra >= 0 ? 'pos' : 'neg'} rotulo="Sobrou" valor={moeda(res.sobra)} nota={`Rendimento do trabalho: ${moeda(res.liquidoTrabalho)}`} />
      </div>

      <div className="two" style={{ alignItems: 'start' }}>
        <section className="card" style={{ overflow: 'hidden' }}>
          {dados === null && <div className="card-b muted">Carregando...</div>}
          <ul className="list">
            {despesas.map((d) => (
              <li key={d.id}>
                <div className="main"><b>{d.descricao}</b><small>{d.categoria} · {dataBR(d.data).slice(0, 5)}</small></div>
                <div className="tail">
                  <span className="amt neg">- {moeda(d.valor)}</span>
                  <Pill tipo={d.natureza === 'profissional' ? 'ok' : 'warn'}>{rotuloNatureza(d.natureza)}</Pill>
                  <span className="row-acoes">
                    <button className="lnk" onClick={() => setEditando(d)} aria-label={`Editar ${d.descricao}`}>Editar</button>
                    <button className="lnk perigo" onClick={() => excluir(d)} aria-label={`Excluir ${d.descricao}`}>Excluir</button>
                  </span>
                </div>
              </li>
            ))}
            {dados && despesas.length === 0 && <li className="muted">Nenhuma despesa neste mês. Anote DAS, material, transporte... e veja quanto o trabalho rende de verdade.</li>}
          </ul>
        </section>
        <section className="card">
          <div className="card-h"><h2>Para onde o dinheiro vai</h2></div>
          <div className="card-b bars">
            {res.categorias.length === 0 && <p className="muted">Nenhuma despesa neste mês.</p>}
            {res.categorias.map((c) => (
              <div className="bar-row" key={c.nome}>
                <div className="bar-top"><b>{c.nome}</b><span>{moeda(c.valor)}</span></div>
                <div className="bar"><i style={{ width: `${(c.valor / res.categorias[0].valor) * 100}%` }} /></div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {editando && (
        <FormularioModal
          titulo={editando === 'novo' ? 'Nova despesa' : 'Editar despesa'}
          campos={camposDespesa}
          opcoes={{}}
          original={editando === 'novo' ? null : editando}
          aoSalvar={gravar}
          onFechar={() => setEditando(null)}
          onSalvo={() => { setEditando(null); carregar() }}
        />
      )}
    </div>
  )
}
