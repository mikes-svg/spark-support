import { describe, expect, it } from 'vitest';
import { unzipSync, strToU8, strFromU8 } from 'fflate';
import {
  attachmentsZipName,
  buildAttachmentsZip,
  partitionFiles,
  uniqueAttachmentNames,
  describeUploadError,
  uploadTicketAttachments,
} from './attachments';

describe('attachments zip', () => {
  it('names the archive after the ticket', () => {
    expect(attachmentsZipName('TKT-0042')).toBe('TKT-0042-attachments.zip');
  });

  it('bundles every file under its own name with its bytes intact', () => {
    const zip = buildAttachmentsZip([
      { name: 'floorplan.png', data: strToU8('png-bytes') },
      { name: 'lease.pdf', data: strToU8('pdf-bytes') },
    ]);
    const out = unzipSync(zip);
    expect(Object.keys(out).sort()).toEqual(['floorplan.png', 'lease.pdf']);
    expect(strFromU8(out['floorplan.png'])).toBe('png-bytes');
    expect(strFromU8(out['lease.pdf'])).toBe('pdf-bytes');
  });
});

describe('partitionFiles', () => {
  const file = (name: string, type: string, size = 10) => ({ name, type, size }) as File;

  it('accepts PNG/JPG/GIF, PDF, Office documents and text', () => {
    const { accepted, rejected } = partitionFiles([
      file('a.png', 'image/png'),
      file('a2.jpg', 'image/jpeg'),
      file('a3.gif', 'image/gif'),
      file('b.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
      file('c.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
      file('d.xls', 'application/vnd.ms-excel'),
      file('e.doc', 'application/msword'),
      file('f.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'),
      file('g.csv', 'text/csv'),
      file('h.pdf', 'application/pdf'),
    ]);
    expect(accepted.map((f) => f.name)).toEqual(['a.png', 'a2.jpg', 'a3.gif', 'b.docx', 'c.xlsx', 'd.xls', 'e.doc', 'f.pptx', 'g.csv', 'h.pdf']);
    expect(rejected).toEqual([]);
  });

  it('rejects WebP/HEIC, executables, archives, unknown types and oversized files, with a reason each', () => {
    const { accepted, rejected } = partitionFiles([
      file('shot.webp', 'image/webp'),
      file('IMG_1.heic', 'image/heic'),
      file('setup.exe', 'application/x-msdownload'),
      file('bundle.zip', 'application/zip'),
      file('mystery.bin', ''),
      file('deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 26 * 1024 * 1024),
    ]);
    expect(accepted).toEqual([]);
    expect(rejected).toEqual([
      'shot.webp (unsupported type)',
      'IMG_1.heic (unsupported type)',
      'setup.exe (unsupported type)',
      'bundle.zip (unsupported type)',
      'mystery.bin (unsupported type)',
      'deck.pptx (over 25MB)',
    ]);
  });
});

describe('uniqueAttachmentNames', () => {
  it('passes through names that are already unique', () => {
    expect(uniqueAttachmentNames(['a.png', 'b.pdf', 'c.txt'])).toEqual(['a.png', 'b.pdf', 'c.txt']);
  });

  it('numbers duplicate image.jpg x3 in a batch', () => {
    expect(uniqueAttachmentNames(['image.jpg', 'image.jpg', 'image.jpg'])).toEqual([
      'image.jpg', 'image (2).jpg', 'image (3).jpg',
    ]);
  });

  it('avoids collisions with existing names', () => {
    expect(uniqueAttachmentNames(['photo.png'], ['photo.png'])).toEqual(['photo (2).png']);
  });

  it('handles files with no extension', () => {
    expect(uniqueAttachmentNames(['Makefile', 'Makefile'])).toEqual(['Makefile', 'Makefile (2)']);
  });

  it('treats dotfiles as having no extension', () => {
    expect(uniqueAttachmentNames(['.bashrc', '.bashrc'])).toEqual(['.bashrc', '.bashrc (2)']);
  });

  it('splits on the last dot for a.tar.gz', () => {
    expect(uniqueAttachmentNames(['a.tar.gz', 'a.tar.gz'])).toEqual(['a.tar.gz', 'a.tar (2).gz']);
  });
});

describe('describeUploadError', () => {
  it('maps storage/quota-exceeded', () => {
    expect(describeUploadError({ code: 'storage/quota-exceeded' })).toMatch(/storage is full/i);
  });

  it('maps storage/unauthorized', () => {
    expect(describeUploadError({ code: 'storage/unauthorized' })).toMatch(/not allowed/i);
  });

  it('maps storage/unauthenticated', () => {
    expect(describeUploadError({ code: 'storage/unauthenticated' })).toMatch(/not allowed/i);
  });

  it('maps storage/retry-limit-exceeded', () => {
    expect(describeUploadError({ code: 'storage/retry-limit-exceeded' })).toMatch(/interrupted/i);
  });

  it('maps storage/canceled', () => {
    expect(describeUploadError({ code: 'storage/canceled' })).toMatch(/interrupted/i);
  });

  it('maps storage/bucket-not-found', () => {
    expect(describeUploadError({ code: 'storage/bucket-not-found' })).toMatch(/misconfigured/i);
  });

  it('maps storage/object-not-found', () => {
    expect(describeUploadError({ code: 'storage/object-not-found' })).toMatch(/misconfigured/i);
  });

  it('maps storage/project-not-found', () => {
    expect(describeUploadError({ code: 'storage/project-not-found' })).toMatch(/misconfigured/i);
  });

  it('includes the code for unknown storage errors', () => {
    const msg = describeUploadError({ code: 'storage/weird' });
    expect(msg).toContain('storage/weird');
    expect(msg).toMatch(/unexpected/i);
  });

  it('handles non-Error input gracefully', () => {
    expect(describeUploadError(null)).toMatch(/unexpected/i);
    expect(describeUploadError('boom')).toMatch(/unexpected/i);
    expect(describeUploadError(42)).toMatch(/unexpected/i);
  });
});

describe('uploadTicketAttachments', () => {
  const fakeStorage = {} as import('firebase/storage').FirebaseStorage;
  const fakeFile = (name: string) => new File(['x'], name, { type: 'image/png' });

  it('uploads all files and reports success', async () => {
    const paths: string[] = [];
    const fakeUpload = async (path: string, _f: File) => { paths.push(path); };
    const result = await uploadTicketAttachments(fakeStorage, 'TKT-0001', [fakeFile('a.png'), fakeFile('b.pdf')], [], fakeUpload);
    expect(result.uploaded).toEqual(['a.png', 'b.pdf']);
    expect(result.failed).toEqual([]);
    expect(paths).toEqual([
      'attachments/TKT-0001/a.png',
      'attachments/TKT-0001/b.pdf',
    ]);
  });

  it('continues past a middle failure and reports it', async () => {
    let call = 0;
    const fakeUpload = async (_path: string, _f: File) => {
      call++;
      if (call === 2) throw { code: 'storage/quota-exceeded' };
    };
    const result = await uploadTicketAttachments(fakeStorage, 'TKT-0002', [fakeFile('a.png'), fakeFile('b.png'), fakeFile('c.png')], [], fakeUpload);
    expect(result.uploaded).toEqual(['a.png', 'c.png']);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].name).toBe('b.png');
    expect(result.failed[0].reason).toMatch(/storage is full/i);
  });

  it('uses unique names and the correct storage path', async () => {
    const paths: string[] = [];
    const fakeUpload = async (path: string, _f: File) => { paths.push(path); };
    const result = await uploadTicketAttachments(fakeStorage, 'TKT-0003', [fakeFile('image.jpg'), fakeFile('image.jpg')], ['image.jpg'], fakeUpload);
    // "image.jpg" collides with existing, so first file becomes "image (2).jpg",
    // second becomes "image (3).jpg"
    expect(result.uploaded).toEqual(['image (2).jpg', 'image (3).jpg']);
    expect(paths).toEqual([
      'attachments/TKT-0003/image (2).jpg',
      'attachments/TKT-0003/image (3).jpg',
    ]);
  });
});
