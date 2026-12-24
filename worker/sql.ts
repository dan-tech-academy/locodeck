// SQL in pieces. A condition that several statements share carries its parameters with it, so that they
// cannot end up in another order than their places:
//
//   const mine = sql`k.project_id = ${project.id}`;
//   sql`SELECT COUNT(*) AS n FROM keys k WHERE ${mine}`
//
// A piece goes in as SQL, and any other value as a parameter. D1 takes 100 parameters a statement, so a
// list is one of them (inList).

export type SqlValue = string | number | null;

export class Sql {
  readonly text: string;
  readonly params: SqlValue[];

  constructor(text: string, params: SqlValue[] = []) {
    this.text = text;
    this.params = params;
  }

  on(db: D1Database): D1PreparedStatement {
    const statement = db.prepare(this.text);
    return this.params.length ? statement.bind(...this.params) : statement;
  }
}

export function sql(parts: TemplateStringsArray, ...values: (SqlValue | Sql)[]): Sql {
  const params: SqlValue[] = [];
  let text = parts[0];
  for (const [i, value] of values.entries()) {
    if (value instanceof Sql) {
      text += value.text;
      params.push(...value.params);
    } else {
      text += "?";
      params.push(value);
    }
    text += parts[i + 1];
  }
  return new Sql(text, params);
}

/** Text of the code itself, such as the name of a column. Never anything that a request sent. */
export const raw = (text: string): Sql => new Sql(text);

/** The values as the right side of IN. */
export const inList = (values: readonly SqlValue[]): Sql => sql`(SELECT value FROM json_each(${JSON.stringify(values)}))`;

// The last condition is the least deep in the expression, of which D1 takes 100 levels: put the one that
// nests the most at the end.
export const allOf = (conditions: Sql[]): Sql => conditions.reduce((all, condition) => sql`${all} AND ${condition}`);
