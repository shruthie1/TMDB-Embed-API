import { notFound } from 'next/navigation';
import PreviewFrame from './PreviewFrame';

export default function Page() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <PreviewFrame />;
}
