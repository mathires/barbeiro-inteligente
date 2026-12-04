import { useState } from 'react'
import Modal from './Modal.jsx'
import Icone from './Icone.jsx'
import { supabase } from '../lib/supabase.js'
import { enderecoRetorno } from '../lib/retornoAuth.js'
import { convidarColaborador, textoConvite, linkWhatsApp } from '../lib/colaborador.js'

/*
 * Dono libera o acesso de um barbeiro ao app.
 * O link de convite volta para o dono mandar pelo WhatsApp (canal que a barbearia ja usa),
 * em vez de depender do e-mail do Supabase. O link vale uma vez e expira.
 */
export default function ModalAcessoColaborador({ profissional, barbearia, onFechar, onLiberado }) {
  const [email, setEmail] = useState(profissional.acesso_email ?? '')
  const [erro, setErro] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [resultado, setResultado] = useState(null)
  const [copiado, setCopiado] = useState(false)

  async function liberar(e) {
    e.preventDefault()
    setErro('')
    const limpo = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(limpo)) { setErro('Informe um e-mail válido, por exemplo nome@gmail.com.'); return }
    setEnviando(true)
    const r = await convidarColaborador(supabase, { profissionalId: profissional.id, email: limpo, retorno: enderecoRetorno() })
    setEnviando(false)
    if (!r.ok) { setErro(r.mensagem); return }
    setResultado(r)
    onLiberado?.()
  }

  const texto = resultado?.link ? textoConvite({ barbearia, nome: profissional.nome, link: resultado.link }) : ''
  async function copiar() {
    try { await navigator.clipboard.writeText(texto); setCopiado(true) } catch { setCopiado(false) }
  }

  return (
    <Modal titulo={`Acesso de ${profissional.nome}`} onFechar={onFechar}>
      {!resultado ? (
        <form onSubmit={liberar} className="frm" noValidate>
          <p className="muted">
            {profissional.nome} vai ver só os próprios atendimentos, comissões e repasses, e poderá anotar as despesas dele (você não vê essas despesas).
            Ele não acessa caixa, clientes, nem outras telas.
          </p>
          <div className="fld">
            <label htmlFor="acesso-email">E-mail do barbeiro</label>
            <input id="acesso-email" className="inp" type="email" inputMode="email" autoComplete="off" placeholder="nome@gmail.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          {erro && <p role="alert" className="frm-err">{erro}</p>}
          <div className="frm-actions">
            <button type="button" className="btn ghost" onClick={onFechar}>Cancelar</button>
            <button className="btn primary" disabled={enviando}>{enviando ? 'Liberando...' : 'Liberar acesso'}</button>
          </div>
        </form>
      ) : resultado.link ? (
        <div className="frm">
          <p role="status" className="tip"><span>Acesso liberado para <b>{resultado.email}</b>. Agora envie o convite para {profissional.nome}.</span></p>
          <p className="muted">O link vale uma vez e expira em 1 hora (padrão do Supabase). Se expirar, use "Reenviar convite" no cartão do barbeiro. Não abra você mesmo: ele cria a senha de quem abrir primeiro.</p>
          {/* empilhados: dois botoes lado a lado nao cabem na largura do celular */}
          <div style={{ display: 'grid', gap: 10 }}>
            <a className="btn primary block" href={linkWhatsApp(texto)} target="_blank" rel="noreferrer"><Icone nome="chat" tam={18} /><span>Enviar no WhatsApp</span></a>
            <button type="button" className="btn ghost block" onClick={copiar}><Icone nome="copy" tam={18} /><span>{copiado ? 'Copiado' : 'Copiar convite'}</span></button>
          </div>
        </div>
      ) : (
        <div className="frm">
          <p role="status" className="tip"><span>Pronto. <b>{resultado.email}</b> já tinha conta no Barbeiro Inteligente e foi ligado a {profissional.nome}.</span></p>
          <p className="muted">Ele entra com o e-mail e a senha que já usa. Se não lembrar, use "Esqueci minha senha" na tela de entrada.</p>
          <div className="frm-actions"><button type="button" className="btn primary" onClick={onFechar}>Fechar</button></div>
        </div>
      )}
    </Modal>
  )
}
