import { Users } from 'lucide-react';
import { avatarColor, avatarText } from '../lib/chatview';

/** A round initial in a colour of its own; a group shows the people icon. */
export function Avatar({ name, group, size }: { name: string; group?: boolean; size?: 'sm' }) {
  return (
    <span className={'avatar chat-avatar' + (size ? ' ' + size : '')} style={{ background: avatarColor(name) }} aria-hidden>
      {group ? <Users size={size ? 15 : 20} /> : avatarText(name)}
    </span>
  );
}
