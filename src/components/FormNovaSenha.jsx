import { useState } from 'react'
import { supabase } from '../lib/supabase.js'
import Icone from './Icone.jsx'
import { SENHA_MIN, validarNovaSenha, mensagemErroAuth } from '../lib/senha.js'

/*
 * Formulario de nova senha, usado em dois lugares:
 *  - Tela "Criar nova senha" (pessoa chegou pelo link do e-mail): pede so a senha nova.
 *  - "Alterar senha" no menu (pessoa ja logada): pede tambem a senha atual. Ela e conferida antes da troca,
 *    para quem pegar o celular desbloqueado nao conseguir trocar a senha do dono.
 */
export default function FormNovaSenha({ pedirAtual = false, classe = 'frm', classeErro = 'frm-err', rotuloSalvar = 'Salvar nova senha', onSalva, acaoSecundaria }) {
  const [atual, setAtual] = useState('')
  const [nova, setNova] = useState('')
  const [confirmacao, setConfirmacao] = useState('')
  const [ver, setVer] = useState(false)
  const [erro, setErro] = useState('')
  const [enviando, setEnviando] = useState(false)
  const tipo = ver ? 'text' : 'password'

  async function salvar(e) {
    e.preventDefault()
    setErro('')
    const invalido = validarNovaSenha({ atual, nova, confirmacao, pedirAtual })
    if (invalido) { setErro(invalido); return }
    setEnviando(true)
    try {
      if (pedirAtual) {
        const { data } = await supabase.auth.getSession()
        const email = data?.session?.user?.email
        const conferida = email ? await supabase.auth.signInWithPassword({ email, password: atual }) : { error: { code: 'session_not_found' } }
        if (conferida.error) {
          const c = conferida.error.code || ''
          setErro(c === 'invalid_credentials' || (conferida.error.message || '').toLowerCase().includes('invalid') ? 'Senha atual incorreta.' : mensagemErroAuth(conferida.error))
          return
        }
      }
      const { error } = await supabase.auth.updateUser({ password: nova })
      if (error) { setErro(mensagemErroAuth(error)); return }
      onSalva?.()
    } catch {
      setErro('Não foi possível concluir agora. Verifique a internet e tente novamente.')
    } finally {
      setEnviando(false)
    }
  }

  const botaoVer = (
    <button type="button" onClick={() => setVer((v) => !v)} aria-label={ver ? 'Ocultar senhas' : 'Mostrar senhas'}><Icone nome="eye" /></button>
  )

  return (
    <form className={classe} onSubmit={salvar} noValidate>
      {pedirAtual && (
        <div className="fld">
          <label htmlFor="senha-atual">Senha atual</label>
          <div className="pw">
            <input id="senha-atual" className="inp" type={tipo} autoComplete="current-password" value={atual} onChange={(e) => setAtual(e.target.value)} />
            {botaoVer}
          </div>
        </div>
      )}
      <div className="fld">
        <label htmlFor="senha-nova">Nova senha</label>
        <div className="pw">
          <input id="senha-nova" className="inp" type={tipo} autoComplete="new-password" value={nova} onChange={(e) => setNova(e.target.value)} aria-describedby="senha-regra" />
          {!pedirAtual && botaoVer}
        </div>
        <small id="senha-regra" className="mudo">Mínimo de {SENHA_MIN} caracteres.</small>
      </div>
      <div className="fld">
        <label htmlFor="senha-confirma">Confirmar nova senha</label>
        <input id="senha-confirma" className="inp" type={tipo} autoComplete="new-password" value={confirmacao} onChange={(e) => setConfirmacao(e.target.value)} />
      </div>
      {erro && <p role="alert" className={classeErro}>{erro}</p>}
      <div className="frm-actions">
        {acaoSecundaria}
        <button className="btn primary" disabled={enviando}>{enviando ? 'Salvando...' : rotuloSalvar}</button>
      </div>
    </form>
  )
}
