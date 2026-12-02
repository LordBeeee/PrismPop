import { useState } from 'react';
import { api, json, message } from './api';
import { Feedback, Modal } from './components';
import { useStudio } from './studio';

export function DeleteAccount({ id, name, onClose, onDeleted }: {
  id: string; name: string; onClose: () => void; onDeleted: () => void;
}) {
  const { guard } = useStudio();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function close() {
    if (!busy) onClose();
  }
  async function remove() {
    setBusy(true);
    setError('');
    try {
      await api(`/api/accounts/${id}`, json('DELETE', {}));
      onDeleted();
    } catch (e) {
      if (!guard(e, remove)) setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return <Modal title="Xóa tài khoản này?" description={`Thông tin và lịch đăng của ${name} trong PrismPop sẽ bị xóa.`} onClose={close}>
    <Feedback error={error} />
    <div className="modal-actions">
      <button className="button secondary" disabled={busy} onClick={close}>Giữ lại</button>
      <button className="button danger" disabled={busy} onClick={() => void remove()}>{busy ? 'Đang xóa…' : 'Xác nhận xóa'}</button>
    </div>
  </Modal>;
}
