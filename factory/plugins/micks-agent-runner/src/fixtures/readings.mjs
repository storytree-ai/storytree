export const GiB = 1024 ** 3;

export const readingWith = ({ cores = 12, load = 0, freeGiB = 20 } = {}) => ({ cores, load1: load, load5: load, memAvailable: freeGiB * GiB });

export const ROOMY = readingWith({ cores: 64, load: 1, freeGiB: 128 });

export const TWO_ROOM = readingWith({ cores: 12, load: 5, freeGiB: 10 });

export const NO_ROOM = readingWith({ cores: 12, load: 11, freeGiB: 20 });

export const ROOMY_TEXT = "free CPU 63.0 cores, free memory 128.0 GB, reserve 2 cores and 3.0 GB";

export const TWO_ROOM_TEXT = "free CPU 7.0 cores, free memory 10.0 GB, reserve 2 cores and 3.0 GB";

export const NO_ROOM_TEXT = "free CPU 1.0 cores, free memory 20.0 GB, reserve 2 cores and 3.0 GB";

export const LONG_LINE = { waiting: 9, limit: 8, holds: true };

export const SHORT_LINE = { waiting: 3, limit: 8, holds: false };

export const LONG_LINE_TEXT = "9 whole test runs waiting, set length 8";

export const SHORT_LINE_TEXT = "3 whole test runs waiting, set length 8";
