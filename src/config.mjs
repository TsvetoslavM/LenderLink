function required(name, value) {
  if (value == null || value === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function loadConfig() {
  return {
    port: Number(process.env.PORT) || 3000,
    databaseUrl: required('DATABASE_URL', process.env.DATABASE_URL),
    apiKey: required('API_KEY', process.env.API_KEY),
    logLevel: process.env.LOG_LEVEL || 'info',
    nodeEnv: process.env.NODE_ENV || 'development',
  };
}
