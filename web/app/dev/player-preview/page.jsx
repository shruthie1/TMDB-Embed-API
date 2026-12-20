import { notFound } from 'next/navigation';
import PreviewShell from './PreviewShell';

// Dev-only review tool for the player redesign. Never served in production.
export const metadata = { title: 'Player preview (dev)' };

export default function Page() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <PreviewShell />;
}
