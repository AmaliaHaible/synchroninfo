export interface Db {
  execute(sql: string, params?: unknown[]): Promise<{ lastInsertId: number; rowsAffected: number }>;
  select<T>(sql: string, params?: unknown[]): Promise<T[]>;
}
