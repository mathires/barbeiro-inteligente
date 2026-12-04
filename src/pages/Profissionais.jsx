import { useMemo, useState } from 'react'
import { Cabecalho, BotaoNovo, Avatar, Aviso, Pill } from '../components/ui.jsx'
import ModalCadastro from '../components/ModalCadastro.jsx'
import ModalAcessoColaborador from '../components/ModalAcessoColaborador.jsx'
import { FormularioModal } from '../components/Formulario.jsx'
import { useCadastro } from '../hooks/useCadastro.js'
import { supabase } from '../lib/supabase.js'
import { concluidosDoMes } from '../lib/mes.js'
import { moeda, hojeISO } from '../lib/formato.js'
import { FORMAS_PAGAMENTO } from '../lib/operacoes.js'
import { comissaoDoAtendimento, competenciasRecentes, registrarRepasse, removerAcesso } from '../lib/colaborador.js'

const campos = [
  { chave: 'nome', rotulo: 'Nome do profissional', tipo: 'texto', obrigatorio: true },
  { chave: 'comissao_pct', rotulo: 'Comissão (%)', tipo: 'percentual', obrigatorio: true, min: 0, max: 100, padrao: '0', dica: '40' },
  { chave: 'ativo', rotulo: 'Profissional ativo (aparece na agenda)', tipo: 'booleano', padrao: true },
]

// Concluidos do mes (cartoes) + saldo acumulado de comissao (a pagar) de cada profissional
async function carregarExtras(barbeariaId, mes) {
  const [concluidos, saldos] = await Promise.all([
    concluidosDoMes(barbeariaId, mes),
    supabase.rpc('saldos_comissao').then((r) => (r.error ? [] : r.data ?? [])),
  ])
  return { concluidos, saldos }
}

const camposRepasse = (sugestao) => [
  { chave: 'competencia', rotulo: 'Comissão referente a', tipo: 'selecao', obrigatorio: true, lista: competenciasRecentes(hojeISO()), padrao: competenciasRecentes(hojeISO(), 1)[0].valor },
  { chave: 'valor', rotulo: 'Valor pago (R$)', tipo: 'moeda', obrigatorio: true, min: 0.01, padrao: sugestao > 0 ? String(sugestao) : '' },
  { chave: 'data', rotulo: 'Data do pagamento', tipo: 'data', obrigatorio: true, padrao: hojeISO },
  { chave: 'forma', rotulo: 'Forma de pagamento', tipo: 'selecao', obrigatorio: true, lista: FORMAS_PAGAMENTO, padrao: 'pix' },
  { chave: 'observacao', rotulo: 'Observação', tipo: 'texto', dica: 'Ex.: adiantamento' },
]

export default function Profissionais({ barbeariaId, barbeariaNome = 'barbearia' }) {
  const cad = useCadastro({ tabela: 'profissionais', barbeariaId, campos, ordem: 'nome', carregarExtras })
  const [acesso, setAcesso] = useState(null)   // profissional com a janela de acesso aberta
  const [repasse, setRepasse] = useState(null) // profissional com a janela de repasse aberta

  const uso = useMemo(() => {
    const m = new Map()
    const pcts = new Map((cad.linhas ?? []).map((p) => [p.id, p.comissao_pct]))
    ;(cad.extras?.concluidos ?? []).forEach((a) => {
      const x = m.get(a.profissional_id) ?? { qtd: 0, valor: 0, comissao: 0 }
      m.set(a.profissional_id, { qtd: x.qtd + 1, valor: x.valor + Number(a.valor), comissao: x.comissao + comissaoDoAtendimento(a, pcts.get(a.profissional_id)) })
    })
    return m
  }, [cad.extras, cad.linhas])
  const saldo = (id) => Number((cad.extras?.saldos ?? []).find((s) => s.profissional_id === id)?.saldo ?? 0)

  async function tirarAcesso(p) {
    if (!window.confirm(`Remover o acesso de ${p.nome} ao app? Ele deixa de ver os recebimentos desta barbearia.`)) return
    const msg = await removerAcesso(supabase, { barbeariaId, profissional: p })
    if (msg) cad.setErro(msg)
    else { cad.carregar(); cad.setAviso(`Acesso de ${p.nome} removido.`) } // carregar() limpa o aviso: avisa depois
  }

  return (
    <div className="wrap">
      <Cabecalho titulo="Profissionais" sub="Barbeiros da agenda, comissões e acesso ao app" acoes={<BotaoNovo rotulo="Novo profissional" onClick={cad.abrirNovo} />} />
      <Aviso erro={cad.erro} info={cad.aviso} />
      {cad.linhas === null && <p className="muted">Carregando...</p>}
      {cad.linhas && cad.linhas.length === 0 && (
        <p className="muted">Cadastre os barbeiros que atendem na sua barbearia (inclusive você, se atender). O login é opcional: você libera depois, se quiser.</p>
      )}
      <div className="svcs">
        {(cad.linhas ?? []).map((p) => {
          const u = uso.get(p.id) ?? { qtd: 0, valor: 0, comissao: 0 }
          const pct = Number(p.comissao_pct)
          const aPagar = saldo(p.id)
          return (
            <article key={p.id} className={`svc${p.ativo ? '' : ' off'}`}>
              <div className="svc-top">
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <Avatar nome={p.nome} grande />
                  <div><h3>{p.nome}</h3><small>Comissão de {String(pct).replace('.', ',')}%</small></div>
                </div>
                <label className="sw" title="Disponível na agenda">
                  <input type="checkbox" checked={Boolean(p.ativo)} onChange={() => cad.atualizar(p, { ativo: !p.ativo })} aria-label={`Profissional ativo: ${p.nome}`} />
                  <span />
                </label>
              </div>
              <div className="price">{moeda(u.valor)}</div>
              <div className="svc-foot"><span>{u.qtd} atendimento{u.qtd === 1 ? '' : 's'} no mês</span><span>{moeda(u.comissao)} de comissão</span></div>
              <div className="svc-foot">
                <span>Comissão a pagar (acumulada)</span>
                <b className={aPagar > 0 ? 'amt neg' : 'amt'} aria-label={`A pagar para ${p.nome}`}>{moeda(aPagar)}</b>
              </div>
              <div className="svc-foot">
                <span>
                  Acesso ao app:{' '}
                  {p.usuario_id ? <Pill tipo="pos">Liberado</Pill> : <Pill tipo="warn">Sem acesso</Pill>}
                  {p.usuario_id && p.acesso_email && <small style={{ display: 'block', overflowWrap: 'anywhere' }}>{p.acesso_email}</small>}
                </span>
              </div>
              <div className="svc-acoes">
                <button className="lnk" onClick={() => cad.setEditando(p)} aria-label={`Editar ${p.nome}`}>Editar</button>
                <button className="lnk" onClick={() => setRepasse(p)} aria-label={`Registrar repasse para ${p.nome}`}>Registrar repasse</button>
                {p.usuario_id ? (
                  <>
                    {/* convite expirado ou perdido: gera outro (se a conta ja tiver senha, so confirma o vinculo) */}
                    <button className="lnk" onClick={() => setAcesso(p)} aria-label={`Reenviar convite para ${p.nome}`}>Reenviar convite</button>
                    <button className="lnk perigo" onClick={() => tirarAcesso(p)} aria-label={`Remover acesso de ${p.nome}`}>Remover acesso</button>
                  </>
                ) : <button className="lnk" onClick={() => setAcesso(p)} aria-label={`Dar acesso ao app para ${p.nome}`}>Dar acesso ao app</button>}
              </div>
            </article>
          )
        })}
      </div>
      <ModalCadastro cad={cad} campos={campos} singular="profissional" />
      {acesso && (
        <ModalAcessoColaborador profissional={acesso} barbearia={barbeariaNome} onFechar={() => setAcesso(null)} onLiberado={cad.carregar} />
      )}
      {repasse && (
        <FormularioModal
          titulo={`Repasse para ${repasse.nome}`}
          campos={camposRepasse(saldo(repasse.id))}
          opcoes={{}}
          rotuloSalvar="Registrar repasse"
          aoSalvar={(l) => registrarRepasse(supabase, { barbeariaId, profissionalId: repasse.id, ...l })}
          onFechar={() => setRepasse(null)}
          onSalvo={() => {
            cad.carregar()
            cad.setAviso(`Repasse para ${repasse.nome} registrado. A despesa foi lançada em Despesas (categoria Comissões), já como paga.`)
            setRepasse(null)
          }}
        />
      )}
    </div>
  )
}
