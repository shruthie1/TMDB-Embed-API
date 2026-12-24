import { notFound } from 'next/navigation';
import Gallery from '../../../components/admin/Gallery';

/**
 * Development-only component gallery (docs/admin-redesign.md). A production
 * build answers 404: NODE_ENV is 'production' there, so the page never
 * renders, and the shell hides its nav link. test/adminGallery.test.jsx.
 */
export const metadata = { title: 'Admin gallery', robots: { index: false, follow: false } };

export default function AdminGalleryPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <Gallery />;
}
