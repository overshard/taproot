// Playwright's Firefox reports webdriver as true, which every bot check reads first.
Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false, configurable: true });
