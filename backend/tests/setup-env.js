// Runs before each test file, before any application module is imported.
process.env.NODE_ENV = 'test';
process.env.DB_NAME = process.env.TEST_DB_NAME || 'miu_voting_test';
process.env.DB_HOST = process.env.TEST_DB_HOST || process.env.DB_HOST || '127.0.0.1';
process.env.DB_USER = process.env.TEST_DB_USER || process.env.DB_USER || 'root';
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD ?? process.env.DB_PASSWORD ?? '';
process.env.SMS_PROVIDER = 'mock';
process.env.BCRYPT_ROUNDS = '4';
process.env.RATE_LIMITS_ENABLED = 'false';
process.env.SCHEDULER_ENABLED = 'false';
process.env.LOG_LEVEL = 'silent';
process.env.OTP_RESEND_COOLDOWN_SECONDS = '60';
process.env.OTP_MAX_PER_PHONE_PER_HOUR = '6';
process.env.OTP_MAX_ATTEMPTS = '3';
process.env.STUDENT_ID_REGEX = '^[0-9]{6,10}$';
process.env.UPLOAD_DIR = process.env.TEST_UPLOAD_DIR || '/tmp/miu-test-uploads';
