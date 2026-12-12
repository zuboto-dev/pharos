import { describe, expect, it } from 'vitest';
import { shortLocation } from './shortLocation';

describe('shortLocation: the short form shown on screen', () => {
  it('a deep path under home keeps only the last folder and the file name', () => {
    expect(
      shortLocation('/Users/name/Documents/clients/acme/2026/contract-final.pdf', 'local'),
    ).toBe('…/2026/contract-final.pdf');
    expect(shortLocation('/home/name/work/a/b/notes.md', 'local')).toBe('…/b/notes.md');
  });

  it('a path just under home starts with "~" and skips nothing', () => {
    expect(shortLocation('/Users/owner/Audits/Batch03-QA-Log.csv', 'local')).toBe(
      '~/Audits/Batch03-QA-Log.csv',
    );
    expect(shortLocation('/Users/owner/todo.txt', 'local')).toBe('~/todo.txt');
    expect(shortLocation('~/Desktop/plan.pdf', 'local')).toBe('~/Desktop/plan.pdf');
  });

  it('a deep path outside home is shortened the same way', () => {
    expect(shortLocation('/Volumes/Backup/2025/q4/scans/receipt.png', 'local')).toBe(
      '…/scans/receipt.png',
    );
  });

  it('Windows paths keep their own separator, with "~" for the home folder', () => {
    expect(shortLocation('C:\\Users\\name\\Documents\\clients\\acme\\contract.pdf', 'local')).toBe(
      '…\\acme\\contract.pdf',
    );
    expect(shortLocation('C:\\Users\\name\\Desktop\\plan.docx', 'local')).toBe(
      '~\\Desktop\\plan.docx',
    );
    expect(shortLocation('D:\\Shared\\Finance\\2026\\ledger.xlsx', 'local')).toBe(
      '…\\2026\\ledger.xlsx',
    );
    expect(shortLocation('D:\\ledger.xlsx', 'local')).toBe('D:\\ledger.xlsx');
  });

  it('web addresses show the site and the last part', () => {
    expect(shortLocation('https://www.example.com/guides/pdf-ua-guide', 'web')).toBe(
      'example.com › pdf-ua-guide',
    );
    expect(shortLocation('https://arxiv.org/abs/1706.03762', 'web')).toBe('arxiv.org › 1706.03762');
    expect(shortLocation('https://example.com/files/Annual%20Report.pdf?x=1#p2', 'web')).toBe(
      'example.com › Annual Report',
    );
    expect(shortLocation('https://github.com/', 'web')).toBe('github.com');
  });

  it('cloud addresses show the site and the source name, not the long id', () => {
    expect(
      shortLocation(
        'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456/view?usp=sharing',
        'cloud',
        'contract-final.pdf',
      ),
    ).toBe('drive.google.com › contract-final');
    expect(shortLocation('https://docs.google.com/document/d/1x2Y3z/edit', 'cloud')).toBe(
      'docs.google.com',
    );
  });

  it('remote places show the server and the file name', () => {
    expect(shortLocation('ssh://nas.local/scans/batch03.pdf', 'remote')).toBe(
      'nas.local › batch03.pdf',
    );
    expect(shortLocation('backup-host:/srv/data/2026/archive.tar', 'remote')).toBe(
      'backup-host › archive.tar',
    );
    expect(shortLocation('s3://bucket/reports/q4.csv', 'remote')).toBe('bucket › q4.csv');
  });

  it('a location that is already short is left as it is', () => {
    expect(shortLocation('notes/plan.md', 'local')).toBe('notes/plan.md');
    expect(shortLocation('/tmp/a.txt', 'local')).toBe('/tmp/a.txt');
    expect(shortLocation('plan.md', 'local')).toBe('plan.md');
  });

  it('the short form is never longer than the full location', () => {
    for (const [loc, type] of [
      ['/Users/name/Documents/clients/acme/2026/contract-final.pdf', 'local'],
      ['https://drive.google.com/file/d/abc123/view', 'cloud'],
      ['https://example.com/pdf-ua-guide', 'web'],
      ['ssh://nas.local/scans/batch03.pdf', 'remote'],
    ] as const) {
      expect(shortLocation(loc, type, 'x.pdf').length).toBeLessThanOrEqual(loc.length);
    }
  });
});
