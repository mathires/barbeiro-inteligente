import { useState } from 'react'
import Modal from './Modal.jsx'
import FormNovaSenha from './FormNovaSenha.jsx'
import { emRecuperacao, limparRecuperacao } from '../lib/retornoAuth.js'

// "Alterar senha" do menu: pede a senha atual (exceto logo apos um link de redefinicao, quando ela e desconhecida)
export default function ModalAlterarSenha({ onFechar }) {
  const [salva, setSalva] = useState(false)
  const pedirAtual = !emRecuperacao()

  return (
    <Modal titulo="Alterar senha" onFechar={onFechar}>
      {salva ? (
        <div className="frm">
          <p role="status">Senha alterada. Da próxima vez, entre com a nova senha.</p>
          <div className="frm-actions"><button type="button" className="btn primary" onClick={onFechar}>Fechar</button></div>
        </div>
      ) : (
        <FormNovaSenha
          pedirAtual={pedirAtual}
          onSalva={() => { limparRecuperacao(); setSalva(true) }}
          acaoSecundaria={<button type="button" className="btn ghost" onClick={onFechar}>Cancelar</button>}
        />
      )}
    </Modal>
  )
}
