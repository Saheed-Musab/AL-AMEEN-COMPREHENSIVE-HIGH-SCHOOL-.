export interface CanonicalGalleryItem {
  id: string;
  title: string;
  description: string;
  category: string;
  image_url: string;
  is_featured: number;
  created_at: string;
}

export interface CanonicalFacilityItem {
  id: string;
  title: string;
  description: string;
  image_url: string;
  category: string;
}

export const GALLERY_CATEGORIES = [
  'Science Laboratory',
  'Computer Laboratory',
  'School Buildings and Environment',
  'Administrative Block',
  'Classrooms and Learning Facilities',
  'School Activities and Events',
  'Other School Facilities',
] as const;

export const FACILITY_CATEGORIES = [
  'Science Laboratory',
  'Computer Laboratory',
  'School Library',
  'Classrooms and Learning Facilities',
  'School Buildings and Environment',
  'Administrative Block',
  'Sports Facilities',
  'Assembly Hall',
  'Staff Room',
  'Other School Facilities',
] as const;

export const NEW_LAB_FACILITY_GALLERY_ITEMS: CanonicalGalleryItem[] = [
  {
    id: 'gal-sci-chem-titration-girls',
    title: 'Science Laboratory — Female Students Titration Practical',
    description:
      'Female students in white laboratory coats and hijabs performing acid-base titration with graduated burettes, retort stands, and conical flasks in the Science Laboratory.',
    category: 'Science Laboratory',
    image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.49_PM__1__09d3b10d.jpeg',
    is_featured: 1,
    created_at: '2026-12-13T12:41:49.000Z',
  },
  {
    id: 'gal-sci-chem-titration-boys',
    title: 'Science Laboratory — Male Students Chemistry Practical',
    description:
      'Male students in green school vests working together at a laboratory bench with a retort stand, burette, conical flask, and chalkboard practical calculations.',
    category: 'Science Laboratory',
    image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.49_PM_12168199.jpeg',
    is_featured: 1,
    created_at: '2026-12-13T12:41:49.500Z',
  },
  {
    id: 'gal-sci-biology-specimens',
    title: 'Biology Practical — Preserved Specimen Examination',
    description:
      'Students in white laboratory coats and school uniforms examining preserved biological specimens in glass jars and petri dishes during a Biology practical session.',
    category: 'Science Laboratory',
    image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.51_PM_c58bdc62.jpeg',
    is_featured: 1,
    created_at: '2026-12-13T12:41:51.000Z',
  },
  {
    id: 'gal-comp-hardware-practical',
    title: 'Computer Laboratory — Practical Hardware Inspection',
    description:
      'Student examining an open desktop computer motherboard and internal hardware components on a workbench during practical ICT and hardware instruction.',
    category: 'Computer Laboratory',
    image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.53_PM_6a73dd81.jpeg',
    is_featured: 1,
    created_at: '2026-12-13T12:41:53.000Z',
  },
  {
    id: 'gal-sci-burette-setup',
    title: 'Chemistry Practical — Burette & Funnel Setup',
    description:
      'Students filling a graduated burette through a funnel mounted on a retort stand above a conical flask during practical volumetric analysis.',
    category: 'Science Laboratory',
    image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.52_PM__1__dfb1566a.jpeg',
    is_featured: 0,
    created_at: '2026-12-13T12:41:52.500Z',
  },
  {
    id: 'gal-sci-bench-reagents',
    title: 'Science Laboratory — Guided Reagent Benchwork',
    description:
      'Students seated along laboratory benches recording practical observations using dropper reagent bottles in front of illustrated science wall charts.',
    category: 'Science Laboratory',
    image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.52_PM_21bc41e9.jpeg',
    is_featured: 0,
    created_at: '2026-12-13T12:41:52.000Z',
  },
  {
    id: 'gal-sci-magazine-spread-32',
    title: 'Science Lab & Hardware Sessions — School Archive Page',
    description:
      'School magazine spread ("Science Lab", page 32) highlighting Chemistry titration, Biology specimen examination, and Computer hardware sessions.',
    category: 'Science Laboratory',
    image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.51_PM__1__76531fbc.jpeg',
    is_featured: 0,
    created_at: '2026-12-13T12:41:51.500Z',
  },
  {
    id: 'gal-sci-magazine-spread-39',
    title: 'Science Laboratories — Full-Class Practicals Archive',
    description:
      'School magazine spread ("Science Laboratories", page 39) documenting group laboratory practicals and supervised classroom observations.',
    category: 'Science Laboratory',
    image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.53_PM__1__41a47b32.jpeg',
    is_featured: 0,
    created_at: '2026-12-13T12:41:53.500Z',
  },
];

export const CANONICAL_GALLERY_ID_SET = new Set(NEW_LAB_FACILITY_GALLERY_ITEMS.map((item) => item.id));

const LAB_FACILITY_ADDITIONS: CanonicalFacilityItem[] = [
  {
    id: 'fac-chemistry-lab',
    title: 'Chemistry Titration Bench & Apparatus',
    description:
      'Students conducting guided volumetric titration experiments using graduated burettes, retort stands, conical flasks, and laboratory reagents.',
    image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.49_PM_12168199.jpeg',
    category: 'Science Laboratory',
  },
  {
    id: 'fac-biology-lab',
    title: 'Biology & Specimen Practical Workspace',
    description:
      'Practical Biology instruction where students inspect preserved biological specimens in jars and petri dishes under staff supervision.',
    image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.51_PM_c58bdc62.jpeg',
    category: 'Science Laboratory',
  },
  {
    id: 'fac-computer-hardware',
    title: 'Computer Hardware Practical Station',
    description:
      'Hands-on computer hardware instruction allowing students to inspect desktop motherboards and internal system components alongside ICT coursework.',
    image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.53_PM_6a73dd81.jpeg',
    category: 'Computer Laboratory',
  },
];

/**
 * Non-destructively populates unpopulated legacy Science Laboratory placeholders
 * while preserving any customized or admin-edited facilities list verbatim.
 */
export function enrichFacilitiesContent(rawFacilities: unknown): CanonicalFacilityItem[] {
  if (!Array.isArray(rawFacilities)) return [];
  const items = rawFacilities.map((entry) => ({
    id: String((entry as Record<string, unknown>)?.id || ''),
    title: String((entry as Record<string, unknown>)?.title || ''),
    description: String((entry as Record<string, unknown>)?.description || ''),
    image_url: String((entry as Record<string, unknown>)?.image_url || ''),
    category: String((entry as Record<string, unknown>)?.category || ''),
  }));

  const sciIdx = items.findIndex((f) => f.id === 'fac-science');
  const needsInitialLabEnrichment =
    sciIdx !== -1 &&
    (!items[sciIdx].image_url.trim() ||
      items[sciIdx].description.includes('Official laboratory photograph can be uploaded from the Admin Dashboard'));

  if (!needsInitialLabEnrichment) {
    return items;
  }

  const enriched = items.map((fac) => {
    if (fac.id === 'fac-science') {
      return {
        ...fac,
        title: fac.title || 'Science Laboratory',
        description:
          'Equipped for hands-on Chemistry titration practicals using burettes, retort stands, and conical flasks, alongside Biology preserved specimen examinations.',
        image_url: '/assets/aistudio/WhatsApp_Image_2026-12-13_at_12.41.49_PM__1__09d3b10d.jpeg',
        category: 'Science Laboratory',
      };
    }
    if (fac.id === 'fac-ict' && (!fac.category || fac.category === 'Classrooms and Learning Facilities')) {
      return {
        ...fac,
        category: 'Computer Laboratory',
      };
    }
    return fac;
  });

  const existingIds = new Set(enriched.map((f) => f.id));
  for (const extra of LAB_FACILITY_ADDITIONS) {
    if (!existingIds.has(extra.id)) {
      enriched.push(extra);
    }
  }
  return enriched;
}

/**
 * Merges database gallery items with newly integrated laboratory & hardware photographs
 * without duplicating existing records or restoring items intentionally removed by an admin.
 */
export function mergeGalleryCatalog<T extends Record<string, unknown>>(
  dbRows: T[],
  dismissedIds: string[] = []
): Array<T | CanonicalGalleryItem> {
  const existingIds = new Set(dbRows.map((r) => String(r.id || '')));
  const existingUrls = new Set(dbRows.map((r) => String(r.image_url || '').trim()).filter(Boolean));
  const dismissed = new Set(dismissedIds.map((id) => String(id)));

  const merged: Array<T | CanonicalGalleryItem> = [...dbRows];
  for (const item of NEW_LAB_FACILITY_GALLERY_ITEMS) {
    if (dismissed.has(item.id)) continue;
    if (existingIds.has(item.id) || existingUrls.has(item.image_url)) continue;
    merged.push(item);
  }

  return merged.sort((a, b) => {
    const featDiff = Number(Boolean(Number((b as Record<string, unknown>).is_featured))) -
      Number(Boolean(Number((a as Record<string, unknown>).is_featured)));
    if (featDiff !== 0) return featDiff;
    return String((b as Record<string, unknown>).created_at || '').localeCompare(
      String((a as Record<string, unknown>).created_at || '')
    );
  });
}
