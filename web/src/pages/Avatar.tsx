import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { avatarUrl } from '../lib/api';
import { avatarColor, avatarText } from '../lib/chatview';

/**
 * A round profile picture when the person has one (userId + fileId), otherwise
 * their initial in a colour of their own; a group shows the people icon.
 */
export function Avatar({ name, group, size, userId, fileId }: { name: string; group?: boolean; size?: 'sm'; userId?: string; fileId?: string | null }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    setSrc('');
    if (!userId || !fileId) return;
    let live = true;
    avatarUrl(userId, fileId)
      .then((u) => live && setSrc(u))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [userId, fileId]);
  return (
    <span className={'avatar chat-avatar' + (size ? ' ' + size : '') + (src ? ' has-photo' : '')} style={{ background: avatarColor(name) }} aria-hidden>
      {src ? <img src={src} alt="" /> : group ? <Users size={size ? 15 : 20} /> : avatarText(name)}
    </span>
  );
}
