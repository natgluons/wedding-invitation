/* Local-only demo mock for zero-PII screenshots. Never push or deploy. */
(() => {
  const realFetch = window.fetch.bind(window);

  const DEMO_PHOTOS = [
    {id: '11111111-1111-4111-8111-111111111101', url: '/assets/prewed-pics/web/DSC_7512.webp', byteSize: 184320, createdAt: Date.parse('2026-12-28T10:15:00Z'), status: 'approved'},
    {id: '11111111-1111-4111-8111-111111111102', url: '/assets/prewed-pics/web/DSC_7533.webp', byteSize: 162400, createdAt: Date.parse('2026-12-28T10:18:00Z'), status: 'approved'},
    {id: '11111111-1111-4111-8111-111111111103', url: '/assets/prewed-pics/web/DSC_7581.webp', byteSize: 148900, createdAt: Date.parse('2026-12-28T10:22:00Z'), status: 'approved'},
    {id: '11111111-1111-4111-8111-111111111104', url: '/assets/prewed-pics/web/DSC_7528.webp', byteSize: 155200, createdAt: Date.parse('2026-12-28T10:26:00Z'), status: 'approved'}
  ];

  const DEMO_GIFTS = [
    {id: 'bca', group: 'domestic', method: 'bca', label: 'Bank Central Asia (BCA)', network: '', account: '1234567890', accountName: 'Richard & Natasha', details: '', link: '', memo: '', swift: '', bankAddress: '', currencies: []},
    {id: 'jago', group: 'domestic', method: 'jago', label: 'Bank Jago', network: '', account: '9876543210', accountName: 'Richard & Natasha', details: '', link: '', memo: '', swift: '', bankAddress: '', currencies: []},
    {id: 'paypal', group: 'international', method: 'paypal', label: 'PayPal', network: '', account: 'hello@example.com', accountName: 'Richard & Natasha', details: '', link: 'https://paypal.me/example', memo: '', swift: '', bankAddress: '', currencies: ['USD', 'EUR']}
  ];

  const DEMO_WISHES = [
    {id: 'w1', name: 'Alex & Taylor', message: 'Wishing you both a lifetime of love, laughter, and endless adventures together!', submittedAt: '2026-12-29T09:15:00.000Z', hidden: false},
    {id: 'w2', name: 'Jordan Lee', message: 'So happy for you two! May your marriage be filled with warmth and joy every single day.', submittedAt: '2026-12-28T14:20:00.000Z', hidden: false},
    {id: 'w3', name: 'Sam & Casey', message: 'Congratulations Richard & Natasha! Counting down the days to celebrate with you in Jakarta.', submittedAt: '2026-12-27T18:45:00.000Z', hidden: false},
    {id: 'w4', name: 'Morgan Chen', message: 'From your first date to forever — cheering you both on from afar. Have the most magical day!', submittedAt: '2026-12-26T11:10:00.000Z', hidden: false},
    {id: 'w5', name: 'Riley & Jamie', message: 'May your home always be full of peace, kindness, and good coffee. Happy wedding!', submittedAt: '2026-12-24T16:30:00.000Z', hidden: false},
    {id: 'w6', name: 'Chris Patel', message: 'Wishing you a beautiful celebration and an even more beautiful life ahead.', submittedAt: '2026-12-22T08:05:00.000Z', hidden: false},
    {id: 'w7', name: 'Hannah Kim', message: 'Two wonderful souls meant for each other. Congratulations!', submittedAt: '2026-12-20T19:40:00.000Z', hidden: false},
    {id: 'w8', name: 'Daniel Brooks', message: 'Can’t wait to raise a glass to the happy couple. Best wishes always!', submittedAt: '2026-12-18T12:00:00.000Z', hidden: false},
    {id: 'w9', name: 'Sophie Laurent', message: 'Sending all our love and warmest blessings for this next chapter together.', submittedAt: '2026-12-15T15:20:00.000Z', hidden: false},
    {id: 'w10', name: 'Elena & Noah', message: 'Here’s to a lifetime of partnership, patience, and joy. Congratulations!', submittedAt: '2026-12-12T10:05:00.000Z', hidden: false}
  ];

  const DEMO_GUESTBOOK = [
    {id: 'g1', name: 'Alex & Taylor', phone: '0812-0000-0101', maxGuests: 2, events: 'both', host: 'Bride', language: 'en', code: 'DEMO1001AB', invited: true, invitedAt: '2026-11-20T09:00:00.000Z', createdAt: 1797900000000},
    {id: 'g2', name: 'Jordan Lee', phone: '0812-0000-0102', maxGuests: 2, events: 'reception', host: 'Groom', language: 'en', code: 'DEMO1002CD', invited: true, invitedAt: '2026-11-20T09:05:00.000Z', createdAt: 1797899000000},
    {id: 'g3', name: 'Sam & Casey', phone: '+62 811-0000-0103', maxGuests: 2, events: 'both', host: 'Bride', language: 'en', code: 'DEMO1003EF', invited: true, invitedAt: '2026-11-20T09:10:00.000Z', createdAt: 1797898000000},
    {id: 'g4', name: 'Morgan Chen', phone: '', maxGuests: 2, events: 'reception', host: 'Groom', language: 'en', code: 'DEMO1004GH', invited: true, invitedAt: '2026-11-21T10:00:00.000Z', createdAt: 1797897000000},
    {id: 'g5', name: 'Riley & Jamie', phone: '0813-0000-0105', maxGuests: 2, events: 'both', host: "Bride's Family", language: 'id', code: 'DEMO1005IJ', invited: true, invitedAt: '2026-11-21T10:10:00.000Z', createdAt: 1797896000000},
    {id: 'g6', name: 'Chris Patel', phone: '0815-0000-0106', maxGuests: 1, events: 'reception', host: "Groom's Family", language: 'en', code: 'DEMO1006KL', invited: true, invitedAt: '2026-11-22T11:00:00.000Z', createdAt: 1797895000000},
    {id: 'g7', name: 'Hannah Kim', phone: '0812-0000-0107', maxGuests: 2, events: 'both', host: 'Bride', language: 'en', code: 'DEMO1007MN', invited: true, invitedAt: '2026-11-22T11:15:00.000Z', createdAt: 1797894000000},
    {id: 'g8', name: 'Daniel Brooks', phone: '', maxGuests: 2, events: 'reception', host: 'Groom', language: 'en', code: 'DEMO1008OP', invited: true, invitedAt: '2026-11-24T13:00:00.000Z', createdAt: 1797893000000},
    {id: 'g9', name: 'Sophie Laurent', phone: '0818-0000-0109', maxGuests: 2, events: 'both', host: 'Bride', language: 'en', code: 'DEMO1009QR', invited: true, invitedAt: '2026-11-25T14:00:00.000Z', createdAt: 1797892000000},
    {id: 'g10', name: 'Elena & Noah', phone: '0812-0000-0110', maxGuests: 2, events: 'both', host: "Groom's Family", language: 'id', code: 'DEMO1010ST', invited: true, invitedAt: '2026-11-26T15:00:00.000Z', createdAt: 1797891000000},
    {id: 'g11', name: 'Grace Lin', phone: '0811-0000-0111', maxGuests: 2, events: 'holy-matrimony', host: "Bride's Family", language: 'id', code: 'DEMO1011UV', invited: true, invitedAt: '2026-12-01T09:00:00.000Z', createdAt: 1797890000000},
    {id: 'g12', name: 'Marcus Tan', phone: '0812-0000-0112', maxGuests: 3, events: 'both', host: 'Groom', language: 'en', code: 'DEMO1012WX', invited: true, invitedAt: '2026-12-02T10:00:00.000Z', createdAt: 1797889000000},
    {id: 'g13', name: 'Chloe & Liam', phone: '', maxGuests: 2, events: 'reception', host: 'Bride', language: 'en', code: 'DEMO1013YZ', invited: true, invitedAt: '2026-12-03T11:00:00.000Z', createdAt: 1797888000000},
    {id: 'g14', name: 'Owen Wright', phone: '0817-0000-0114', maxGuests: 2, events: 'reception', host: 'Groom', language: 'en', code: 'DEMO1014AA', invited: true, invitedAt: '2026-12-05T12:00:00.000Z', createdAt: 1797887000000},
    {id: 'g15', name: 'Mia & Ethan', phone: '0812-0000-0115', maxGuests: 4, events: 'both', host: "Bride's Family", language: 'id', code: 'DEMO1015BB', invited: true, invitedAt: '2026-12-07T09:30:00.000Z', createdAt: 1797886000000},
    {id: 'g16', name: 'Lucas Meyer', phone: '0813-0000-0116', maxGuests: 2, events: 'reception', host: "Groom's Family", language: 'id', code: 'DEMO1016CC', invited: true, invitedAt: '2026-12-09T14:20:00.000Z', createdAt: 1797885000000},
    {id: 'g17', name: 'Aria & Leo', phone: '', maxGuests: 2, events: 'both', host: 'Bride', language: 'en', code: 'DEMO1017DD', invited: false, invitedAt: null, createdAt: 1797884000000},
    {id: 'g18', name: 'Benjamin Park', phone: '0812-0000-0118', maxGuests: 2, events: 'reception', host: 'Groom', language: 'en', code: 'DEMO1018EE', invited: false, invitedAt: null, createdAt: 1797883000000},
    {id: 'g19', name: 'Zoe & Nathan', phone: '0811-0000-0119', maxGuests: 2, events: 'both', host: "Bride's Family", language: 'id', code: 'DEMO1019FF', invited: true, invitedAt: '2026-12-12T10:00:00.000Z', createdAt: 1797882000000},
    {id: 'g20', name: 'Claire & Ryan', phone: '0812-0000-0120', maxGuests: 2, events: 'reception', host: '', language: 'en', code: 'DEMO1020GG', invited: false, invitedAt: null, createdAt: 1797881000000},
    {id: 'g21', name: 'Emma & Julian', phone: '0819-0000-0121', maxGuests: 2, events: 'both', host: "Groom's Family", language: 'en', code: 'DEMO1021HH', invited: true, invitedAt: '2026-12-14T16:00:00.000Z', createdAt: 1797880000000},
    {id: 'g22', name: 'Victor & Olivia', phone: '', maxGuests: 2, events: 'reception', host: 'Groom', language: 'en', code: 'DEMO1022II', invited: false, invitedAt: null, createdAt: 1797879000000}
  ];

  const DEMO_RSVP_HISTORY = [
    {requestId: 'r15', submittedAt: '2026-12-28 19:10:00', submittedTs: Date.parse('2026-12-28T12:10:00Z'), guestCode: 'DEMO1001AB', action: 'update', name: 'Alex & Taylor', attendance: 'attending', guests: 2, events: 'Holy Matrimony + Reception', privateNote: '', invitedAs: 'Alex & Taylor', page: 'https://example.com/'},
    {requestId: 'r14', submittedAt: '2026-12-26 15:30:00', submittedTs: Date.parse('2026-12-26T08:30:00Z'), guestCode: 'DEMO1015BB', action: 'create', name: 'Mia & Ethan', attendance: 'attending', guests: 4, events: 'Holy Matrimony + Reception', privateNote: '', invitedAs: 'Mia & Ethan', page: 'https://example.com/'},
    {requestId: 'r13', submittedAt: '2026-12-25 11:20:00', submittedTs: Date.parse('2026-12-25T04:20:00Z'), guestCode: 'DEMO1014AA', action: 'create', name: 'Owen Wright', attendance: 'attending', guests: 2, events: 'Reception only', privateNote: '', invitedAs: 'Owen Wright', page: 'https://example.com/'},
    {requestId: 'r12', submittedAt: '2026-12-22 18:45:00', submittedTs: Date.parse('2026-12-22T11:45:00Z'), guestCode: 'DEMO1013YZ', action: 'create', name: 'Chloe & Liam', attendance: 'not-attending', guests: 0, events: '', privateNote: '', invitedAs: 'Chloe & Liam', page: 'https://example.com/'},
    {requestId: 'r11', submittedAt: '2026-12-20 14:15:00', submittedTs: Date.parse('2026-12-20T07:15:00Z'), guestCode: 'DEMO1012WX', action: 'create', name: 'Marcus Tan', attendance: 'attending', guests: 3, events: 'Holy Matrimony + Reception', privateNote: '', invitedAs: 'Marcus Tan', page: 'https://example.com/'},
    {requestId: 'r10', submittedAt: '2026-12-18 09:40:00', submittedTs: Date.parse('2026-12-18T02:40:00Z'), guestCode: 'DEMO1011UV', action: 'create', name: 'Grace Lin', attendance: 'attending', guests: 2, events: 'Holy Matrimony only', privateNote: '', invitedAs: 'Grace Lin', page: 'https://example.com/'},
    {requestId: 'r9', submittedAt: '2026-12-15 20:05:00', submittedTs: Date.parse('2026-12-15T13:05:00Z'), guestCode: 'DEMO1010ST', action: 'create', name: 'Elena & Noah', attendance: 'attending', guests: 2, events: 'Holy Matrimony + Reception', privateNote: '', invitedAs: 'Elena & Noah', page: 'https://example.com/'},
    {requestId: 'r8', submittedAt: '2026-12-12 16:50:00', submittedTs: Date.parse('2026-12-12T09:50:00Z'), guestCode: 'DEMO1009QR', action: 'create', name: 'Sophie Laurent', attendance: 'attending', guests: 2, events: 'Reception only', privateNote: '', invitedAs: 'Sophie Laurent', page: 'https://example.com/'},
    {requestId: 'r7', submittedAt: '2026-12-08 13:10:00', submittedTs: Date.parse('2026-12-08T06:10:00Z'), guestCode: 'DEMO1008OP', action: 'create', name: 'Daniel Brooks', attendance: 'not-attending', guests: 0, events: '', privateNote: '', invitedAs: 'Daniel Brooks', page: 'https://example.com/'},
    {requestId: 'r6', submittedAt: '2026-12-05 10:25:00', submittedTs: Date.parse('2026-12-05T03:25:00Z'), guestCode: 'DEMO1007MN', action: 'create', name: 'Hannah Kim', attendance: 'attending', guests: 2, events: 'Holy Matrimony + Reception', privateNote: '', invitedAs: 'Hannah Kim', page: 'https://example.com/'},
    {requestId: 'r5', submittedAt: '2026-12-01 19:00:00', submittedTs: Date.parse('2026-12-01T12:00:00Z'), guestCode: 'DEMO1006KL', action: 'create', name: 'Chris Patel', attendance: 'attending', guests: 1, events: 'Reception only', privateNote: '', invitedAs: 'Chris Patel', page: 'https://example.com/'},
    {requestId: 'r4', submittedAt: '2026-11-28 17:30:00', submittedTs: Date.parse('2026-11-28T10:30:00Z'), guestCode: 'DEMO1005IJ', action: 'create', name: 'Riley & Jamie', attendance: 'attending', guests: 2, events: 'Holy Matrimony + Reception', privateNote: '', invitedAs: 'Riley & Jamie', page: 'https://example.com/'},
    {requestId: 'r3', submittedAt: '2026-11-25 12:40:00', submittedTs: Date.parse('2026-11-25T05:40:00Z'), guestCode: 'DEMO1004GH', action: 'create', name: 'Morgan Chen', attendance: 'attending', guests: 2, events: 'Reception only', privateNote: '', invitedAs: 'Morgan Chen', page: 'https://example.com/'},
    {requestId: 'r2', submittedAt: '2026-11-22 21:15:00', submittedTs: Date.parse('2026-11-22T14:15:00Z'), guestCode: 'DEMO1002CD', action: 'create', name: 'Jordan Lee', attendance: 'attending', guests: 2, events: 'Reception only', privateNote: '', invitedAs: 'Jordan Lee', page: 'https://example.com/'},
    {requestId: 'r1', submittedAt: '2026-11-21 15:00:00', submittedTs: Date.parse('2026-11-21T08:00:00Z'), guestCode: 'DEMO1001AB', action: 'create', name: 'Alex & Taylor', attendance: 'attending', guests: 2, events: 'Reception only', privateNote: '', invitedAs: 'Alex & Taylor', page: 'https://example.com/'}
  ];

  const DEMO_WISHLIST = [
    {id: 'espresso-machine', name: 'Espresso Machine', description: 'For slow Sunday mornings together.', image: '/assets/demo-gifts/espresso-machine.svg', link: 'https://example.com/espresso', price: 'Rp 2.800.000', hidden: false, sort: 0, hasImage: true, imagePath: '/assets/demo-gifts/espresso-machine.svg', imageBytes: 14336, claimed: true, claimedBy: 'Alex & Taylor', mine: false},
    {id: 'linen-bedding', name: 'Linen Bedding Set', description: 'Warm neutral cotton-linen sheets.', image: '/assets/demo-gifts/linen-bedding.svg', link: 'https://example.com/linen', price: 'Rp 1.400.000', hidden: false, sort: 1, hasImage: true, imagePath: '/assets/demo-gifts/linen-bedding.svg', imageBytes: 12288, claimed: true, claimedBy: 'Jordan Lee', mine: false},
    {id: 'ceramic-dinnerware', name: 'Ceramic Dinnerware Set', description: 'Table setting for four.', image: '/assets/demo-gifts/ceramic-dinnerware.svg', link: 'https://example.com/dinnerware', price: 'Rp 1.250.000', hidden: false, sort: 2, hasImage: true, imagePath: '/assets/demo-gifts/ceramic-dinnerware.svg', imageBytes: 11264, claimed: false, claimedBy: '', mine: false},
    {id: 'stand-mixer', name: 'Stand Mixer', description: 'For weekend baking projects.', image: '/assets/demo-gifts/stand-mixer.svg', link: 'https://example.com/mixer', price: 'Rp 3.500.000', hidden: false, sort: 3, hasImage: true, imagePath: '/assets/demo-gifts/stand-mixer.svg', imageBytes: 15360, claimed: false, claimedBy: '', mine: false},
    {id: 'air-purifier', name: 'Air Purifier', description: 'Quiet HEPA filter for the bedroom.', image: '/assets/demo-gifts/air-purifier.svg', link: 'https://example.com/purifier', price: 'Rp 1.900.000', hidden: false, sort: 4, hasImage: true, imagePath: '/assets/demo-gifts/air-purifier.svg', imageBytes: 13312, claimed: true, claimedBy: 'Sam & Casey', mine: false},
    {id: 'cast-iron-pot', name: 'Cast Iron Dutch Oven', description: 'For comforting soups and stews.', image: '/assets/demo-gifts/cast-iron-pot.svg', link: 'https://example.com/dutch-oven', price: 'Rp 1.600.000', hidden: false, sort: 5, hasImage: true, imagePath: '/assets/demo-gifts/cast-iron-pot.svg', imageBytes: 12288, claimed: false, claimedBy: '', mine: false},
    {id: 'luggage-set', name: 'Carry-On Luggage Pair', description: 'Ready for our honeymoon travels.', image: '/assets/demo-gifts/luggage-set.svg', link: 'https://example.com/luggage', price: 'Rp 2.400.000', hidden: false, sort: 6, hasImage: true, imagePath: '/assets/demo-gifts/luggage-set.svg', imageBytes: 14336, claimed: false, claimedBy: '', mine: false},
    {id: 'kettle', name: 'Gooseneck Electric Kettle', description: 'Temperature-controlled pour over.', image: '/assets/demo-gifts/kettle.svg', link: 'https://example.com/kettle', price: 'Rp 850.000', hidden: false, sort: 7, hasImage: true, imagePath: '/assets/demo-gifts/kettle.svg', imageBytes: 11264, claimed: false, claimedBy: '', mine: false},
    {id: 'towel-set', name: 'Organic Bath Towel Set', description: 'Plush hotel-grade cotton towels.', image: '/assets/demo-gifts/towel-set.svg', link: 'https://example.com/towels', price: 'Rp 650.000', hidden: false, sort: 8, hasImage: true, imagePath: '/assets/demo-gifts/towel-set.svg', imageBytes: 10240, claimed: true, claimedBy: 'Hannah Kim', mine: false},
    {id: 'cutlery-set', name: 'Brushed Gold Cutlery Set', description: '24-piece dining flatware set.', image: '/assets/demo-gifts/cutlery-set.svg', link: 'https://example.com/cutlery', price: 'Rp 950.000', hidden: false, sort: 9, hasImage: true, imagePath: '/assets/demo-gifts/cutlery-set.svg', imageBytes: 11264, claimed: false, claimedBy: '', mine: false},
    {id: 'rice-cooker', name: 'Smart Rice Cooker', description: 'Everyday kitchen essential.', image: '/assets/demo-gifts/rice-cooker.svg', link: 'https://example.com/cooker', price: 'Rp 1.100.000', hidden: false, sort: 10, hasImage: true, imagePath: '/assets/demo-gifts/rice-cooker.svg', imageBytes: 12288, claimed: false, claimedBy: '', mine: false}
  ];

  const json = (data, status = 200) => new Response(JSON.stringify(data), {
    status,
    headers: {'Content-Type': 'application/json; charset=utf-8'}
  });

  if (window.WEDDING_CONFIG) {
    window.WEDDING_CONFIG.cameraEndpoint = window.location.origin;
    window.WEDDING_CONFIG.validationEndpoint = window.location.origin + '/validate';
    window.WEDDING_CONFIG.rsvpEndpoint = window.location.origin + '/rsvp';
  }

  window.fetch = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
    let url;
    try { url = new URL(urlStr, window.location.origin); } catch { return realFetch(input, init); }
    const path = url.pathname;
    const isMockApi = url.hostname.endsWith('.workers.dev') || url.hostname === 'script.google.com' ||
      ['/validate', '/public-content', '/rsvp', '/wishes', '/wishlist/claim'].includes(path) ||
      path.startsWith('/camera/') || path.startsWith('/wishes/') || path.startsWith('/guestbook/') ||
      path.startsWith('/rsvp/') || path.startsWith('/wishlist/admin');
    if (!isMockApi) return realFetch(input, init);
    const method = (init.method || 'GET').toUpperCase();
    const parseBody = () => {
      try { return JSON.parse(init.body || '{}'); } catch { return {}; }
    };

    if (path === '/validate' && method === 'POST') {
      return json({
        ok: true,
        guest: {name: 'Valued Guest', maxGuests: 2},
        gifts: DEMO_GIFTS,
        wishlist: DEMO_WISHLIST.filter(w => !w.hidden),
        source: 'edge',
        wishesSource: 'edge',
        wish: null
      });
    }

    if (path === '/public-content' && method === 'GET') {
      return json({ok: true, gifts: DEMO_GIFTS, wishesSource: 'edge', wishes: DEMO_WISHES, total: DEMO_WISHES.length, hasMore: false});
    }

    if (path === '/rsvp') {
      if (method === 'POST') {
        const body = parseBody();
        return json({ok: true, updated: false, submittedAt: '2026-12-30 14:00:00', wish: body.type === 'wish' ? {name: 'Valued Guest', message: body.message, submittedAt: new Date().toISOString()} : undefined, wishes: DEMO_WISHES});
      }
      return json({ok: true, guest: {name: 'Valued Guest', maxGuests: 2}, response: null, wish: null, gifts: DEMO_GIFTS, wishlist: DEMO_WISHLIST});
    }

    if (path === '/wishes' && method === 'GET') {
      const limit = Number(url.searchParams.get('limit')) || 10;
      const offset = Number(url.searchParams.get('offset')) || 0;
      const slice = DEMO_WISHES.filter(w => !w.hidden).slice(offset, offset + limit);
      return json({ok: true, wishes: slice, total: DEMO_WISHES.length, hasMore: offset + slice.length < DEMO_WISHES.length, source: 'edge'});
    }

    if (path === '/wishes' && method === 'POST') {
      const body = parseBody();
      const wish = {id: 'w-you', name: 'Valued Guest', message: String(body.message || '').trim(), submittedAt: new Date().toISOString(), hidden: false};
      const idx = DEMO_WISHES.findIndex(w => w.id === 'w-you');
      if (idx >= 0) DEMO_WISHES[idx] = wish; else DEMO_WISHES.unshift(wish);
      return json({ok: true, wish, wishes: DEMO_WISHES.slice(0, 10), total: DEMO_WISHES.length, hasMore: DEMO_WISHES.length > 10, source: 'edge'});
    }

    if (path === '/wishlist/claim' && method === 'POST') {
      const body = parseBody();
      const item = DEMO_WISHLIST.find(w => w.id === body.id);
      if (!item) return json({ok: false, error: 'Gift not found'}, 404);
      item.claimed = body.release !== true;
      item.mine = item.claimed;
      item.claimedBy = item.claimed ? 'Valued Guest' : '';
      return json({ok: true, id: item.id, name: item.name, claimed: item.claimed});
    }

    if (path === '/camera/state' || path === '/camera/public/state') {
      return json({
        ok: true, public: path.includes('/public/'), deviceToken: 'demo-device-token',
        confirmed: true, exposures: 12, used: DEMO_PHOTOS.length,
        revealed: true, unlocked: true, closed: false,
        unlockAt: '2027-01-17T06:00:00.000Z', revealAt: '2027-01-17T06:00:00.000Z', closeAt: '2027-01-17T15:00:00.000Z',
        photos: DEMO_PHOTOS
      });
    }

    if (path.startsWith('/camera/photo/') || path.startsWith('/camera/public/photo/')) {
      const id = path.split('/').pop();
      const found = DEMO_PHOTOS.find(p => p.id === id) || DEMO_PHOTOS[0];
      return realFetch(found.url);
    }

    if (path === '/camera/admin' && method === 'GET') {
      return json({
        ok: true, revealed: false,
        unlockAt: '2027-01-17T06:00:00.000Z', revealAt: '2027-01-17T06:00:00.000Z', closeAt: '2027-01-17T15:00:00.000Z',
        closed: false, override: 'auto', photos: DEMO_PHOTOS
      });
    }

    if (path === '/camera/moderate' && method === 'POST') {
      const body = parseBody();
      const idx = DEMO_PHOTOS.findIndex(p => p.id === body.id);
      if (idx >= 0) DEMO_PHOTOS.splice(idx, 1);
      return json({ok: true});
    }

    if (path === '/wishes/admin' && method === 'GET') {
      const offset = Number(url.searchParams.get('offset')) || 0;
      const limit = Number(url.searchParams.get('limit')) || 8;
      return json({ok: true, source: 'edge', total: DEMO_WISHES.length, items: DEMO_WISHES.slice(offset, offset + limit), limit, offset});
    }

    if (path === '/wishes/admin/moderate' && method === 'POST') {
      const body = parseBody();
      const idx = DEMO_WISHES.findIndex(w => w.id === body.id);
      if (idx >= 0) {
        if (body.action === 'remove') DEMO_WISHES.splice(idx, 1);
        else DEMO_WISHES[idx].hidden = body.action === 'hide';
      }
      return json({ok: true});
    }

    if (path === '/guestbook/admin' && method === 'GET') {
      return json({ok: true, items: DEMO_GUESTBOOK});
    }

    if (path === '/guestbook/admin/save' && method === 'POST') {
      const body = parseBody();
      const idx = DEMO_GUESTBOOK.findIndex(g => g.id === body.id);
      const item = {
        id: body.id || 'g-' + Date.now(),
        name: String(body.name || 'Guest').trim(),
        phone: String(body.phone || '').trim(),
        maxGuests: Number(body.maxGuests) || 2,
        events: body.events || 'both',
        host: String(body.host || '').trim(),
        language: body.language === 'id' ? 'id' : 'en',
        code: body.code || 'DEMO9999XX',
        invited: typeof body.invited === 'boolean' ? body.invited : (idx >= 0 ? DEMO_GUESTBOOK[idx].invited : false),
        invitedAt: new Date().toISOString(),
        createdAt: Date.now()
      };
      if (idx >= 0) DEMO_GUESTBOOK[idx] = item; else DEMO_GUESTBOOK.unshift(item);
      return json({ok: true, item});
    }

    if (path === '/guestbook/admin/toggle' && method === 'POST') {
      const body = parseBody();
      const item = DEMO_GUESTBOOK.find(g => g.id === body.id);
      if (item) { item.invited = Boolean(body.invited); item.invitedAt = item.invited ? new Date().toISOString() : null; }
      return json({ok: true, item});
    }

    if (path === '/guestbook/admin/remove' && method === 'POST') {
      const body = parseBody();
      const idx = DEMO_GUESTBOOK.findIndex(g => g.id === body.id);
      if (idx >= 0) DEMO_GUESTBOOK.splice(idx, 1);
      return json({ok: true});
    }

    if (path === '/rsvp/admin' && method === 'GET') {
      return json({ok: true, items: DEMO_RSVP_HISTORY});
    }

    if (path === '/rsvp/admin/record' && method === 'POST') {
      const body = parseBody();
      const g = DEMO_GUESTBOOK.find(x => x.code === body.code) || {name: 'Guest', code: body.code};
      const evMap = {both: 'Holy Matrimony + Reception', 'holy-matrimony': 'Holy Matrimony only', reception: 'Reception only'};
      const item = {
        requestId: 'r-' + Date.now(),
        submittedAt: '2026-12-30 14:00:00',
        submittedTs: Date.now(),
        guestCode: g.code,
        action: DEMO_RSVP_HISTORY.some(h => h.guestCode === g.code) ? 'update' : 'create',
        name: g.name,
        attendance: body.attendance,
        guests: body.attendance === 'attending' ? Number(body.guests) || 1 : 0,
        events: body.attendance === 'attending' ? (evMap[body.events] || 'Reception only') : '',
        privateNote: '',
        invitedAs: g.name,
        page: 'dashboard'
      };
      DEMO_RSVP_HISTORY.unshift(item);
      return json({ok: true, item});
    }

    if (path.startsWith('/wishlist/image/') && method === 'GET') {
      const id = decodeURIComponent(path.slice('/wishlist/image/'.length));
      const item = DEMO_WISHLIST.find(w => w.id === id);
      return realFetch((item && item.image) || '/assets/demo-gifts/espresso-machine.svg');
    }

    if (path === '/wishlist/admin' && method === 'GET') {
      return json({ok: true, source: 'edge', items: DEMO_WISHLIST});
    }

    if (path === '/wishlist/admin/save' && method === 'POST') {
      const body = parseBody();
      const idx = DEMO_WISHLIST.findIndex(w => w.id === body.id);
      const id = body.id || String(body.name || 'gift').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const item = {
        id, name: body.name, description: body.description || '', image: body.image || '',
        link: body.link || '', price: body.price || '', hidden: body.hidden === true,
        sort: Number.isInteger(body.sort) ? body.sort : DEMO_WISHLIST.length,
        hasImage: false, imagePath: '', imageBytes: 0,
        claimed: idx >= 0 ? DEMO_WISHLIST[idx].claimed : false,
        claimedBy: idx >= 0 ? DEMO_WISHLIST[idx].claimedBy : '',
        mine: false
      };
      if (idx >= 0) DEMO_WISHLIST[idx] = item; else DEMO_WISHLIST.push(item);
      return json({ok: true, id});
    }

    if (path === '/wishlist/admin/remove' && method === 'POST') {
      const body = parseBody();
      const idx = DEMO_WISHLIST.findIndex(w => w.id === body.id);
      if (idx >= 0) DEMO_WISHLIST.splice(idx, 1);
      return json({ok: true});
    }

    if (path === '/wishlist/admin/release' && method === 'POST') {
      const body = parseBody();
      const item = DEMO_WISHLIST.find(w => w.id === body.id);
      if (item) { item.claimed = false; item.claimedBy = ''; item.mine = false; }
      return json({ok: true});
    }

    if (path === '/wishlist/admin/reorder' && method === 'POST') {
      const body = parseBody();
      if (Array.isArray(body.order)) {
        const byId = new Map(DEMO_WISHLIST.map(g => [g.id, g]));
        const next = body.order.map((id, i) => { const g = byId.get(id); if (g) g.sort = i; return g; }).filter(Boolean);
        DEMO_WISHLIST.splice(0, DEMO_WISHLIST.length, ...next);
      }
      return json({ok: true});
    }

    return json({ok: true});
  };
})();
