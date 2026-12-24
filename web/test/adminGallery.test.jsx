// @vitest-environment jsdom
// The component gallery is for development only: production answers 404.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

const notFound = vi.fn(() => { throw new Error('NEXT_NOT_FOUND'); });
vi.mock('next/navigation', () => ({ notFound: () => notFound(), usePathname: () => '/admin/gallery' }));

import AdminGalleryPage from '../app/admin/gallery/page';

afterEach(() => { cleanup(); vi.unstubAllEnvs(); notFound.mockClear(); });

describe('admin gallery', () => {
  it('is not found in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => AdminGalleryPage()).toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalled();
  });
  it('renders in development, every number labelled as sample data', () => {
    vi.stubEnv('NODE_ENV', 'development');
    render(AdminGalleryPage());
    expect(screen.getByText(/Every number on this page is made up sample data/)).toBeTruthy();
    expect(screen.getAllByText('Sample data').length).toBeGreaterThanOrEqual(8);
    expect(screen.getByRole('table', { name: 'Sample providers' })).toBeTruthy();
  });
});
