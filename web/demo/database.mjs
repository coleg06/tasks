// SQLite's object API is synchronous. In particular a batch must never yield between statements.
export function databasePort(db) {
  const execute = (query, values) => {
    const before = db.changes(true);
    const results = db.selectObjects(query, values);
    return {
      results,
      success: true,
      meta: {
        changes: db.changes(true) - before,
        last_row_id: db.selectValue('SELECT last_insert_rowid()'),
      },
    };
  };
  function prepare(query, values = []) {
    return {
      bind: (...params) => prepare(query, params),
      execute: () => execute(query, values),
      async first(column) {
        const row = this.execute().results[0];
        if (!row) return null;
        return column === undefined ? row : row[column];
      },
      async all() {
        return this.execute();
      },
      async run() {
        return this.execute();
      },
    };
  }
  return {
    prepare,
    async batch(statements) {
      return db.transaction(() => statements.map((statement) => statement.execute()));
    },
  };
}
