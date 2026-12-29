// A small fictional studio preparing its first field guide. All dates follow the visitor's clock.
export const visitor = 'alex@example.invalid';
export function seed(db, today) {
  const people = [
    ['alex', 'Alex', 'Morgan'],
    ['mina', 'Mina', 'Park'],
    ['sam', 'Sam', 'Reyes'],
  ];
  const work = [
    [
      'TRAIL',
      'Review the trail map',
      'in_progress',
      'high',
      'alex',
      0,
      'Check the new trail names against the park signs. Flag any turns that need a clearer marker.',
    ],
    [
      'TRAIL',
      'Confirm the print date',
      'blocked',
      'high',
      'sam',
      1,
      'We need the final page count before the printer can reserve a slot.',
    ],
    [
      'STUDIO',
      'Choose a cover photo',
      'in_progress',
      'medium',
      'mina',
      2,
      'Compare the sunrise and river photos at thumbnail size. Leave the final choice in a comment.',
    ],
    [
      'TRAIL',
      'Proofread the gear checklist',
      'not_started',
      'medium',
      'agent',
      3,
      'Check for duplicate items and inconsistent units. Post suggested edits for the team.',
    ],
    [
      'STUDIO',
      'Send the release notes',
      'not_started',
      'low',
      'alex',
      5,
      'Share the new guide with our early readers and thank everyone who sent feedback.',
    ],
    [
      'TRAIL',
      'Plan a second edition',
      'backlog',
      'low',
      null,
      null,
      'Collect ideas for winter routes and a fold-out map.',
    ],
    [
      'STUDIO',
      'Export the launch artwork',
      'done',
      'medium',
      'mina',
      -1,
      'Prepare square and landscape versions of the artwork.',
    ],
    [
      'TRAIL',
      'Check trail distances',
      'done',
      'high',
      'agent',
      -2,
      'Compare the submitted distances with the recorded walk.',
    ],
    [
      'TRAIL',
      'Write the introduction',
      'in_progress',
      'medium',
      'alex',
      1,
      'Describe who the routes are for and how to read the difficulty ratings.',
    ],
    [
      'PERSONAL',
      'Pack a notebook for the walk',
      'not_started',
      null,
      'alex',
      0,
      'Bring a pencil and the latest printed map.',
    ],
  ];
  db.transaction(() => {
    for (const [name, first, last] of people) {
      db.exec({
        sql: 'INSERT INTO users (email, first_name, last_name) VALUES (?, ?, ?)',
        bind: [`${name}@example.invalid`, first, last],
      });
    }
    db.exec(`
      INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role)
        SELECT w.id, u.id, 'member' FROM workspaces w CROSS JOIN users u;
      INSERT OR IGNORE INTO user_permissions (user_id, permission_key)
        SELECT u.id, p.key FROM users u CROSS JOIN permissions p
        WHERE p.key IN ('tasks.view','tasks.manage','tasks.comment');
      INSERT INTO projects (workspace_id, project_key, name)
        SELECT id, 'TRAIL', 'Field guide' FROM workspaces;
      INSERT INTO projects (workspace_id, project_key, name)
        SELECT id, 'STUDIO', 'Launch campaign' FROM workspaces;
      INSERT OR IGNORE INTO project_members (project_id, user_id, role)
        SELECT p.id, u.id, 'editor' FROM projects p CROSS JOIN users u WHERE p.project_type = 'shared';
    `);
    const user = (name) =>
      name === null
        ? null
        : db.selectValue('SELECT id FROM users WHERE email=?', [
            name === 'agent' ? 'agent@tasks.invalid' : `${name}@example.invalid`,
          ]);
    for (const [
      index,
      [project, title, status, priority, assignee, days, description],
    ] of work.entries()) {
      const seq = index + 1;
      const key = project === 'PERSONAL' ? `PERSONAL-${user('alex')}` : project;
      db.exec({
        sql: `INSERT INTO tasks (task_key, seq, title, description, status, priority, assignee_user_id,
          created_by_user_id, due_date, sort_key, workspace_id, project_id, completed_at)
          SELECT ?,?,?,?,?,?,?,?,date(?,?),?,workspace_id,id,CASE WHEN ?='done' THEN datetime('now') END
          FROM projects WHERE project_key=?`,
        bind: [
          `T-${seq}`,
          seq,
          title,
          description,
          status,
          priority,
          user(assignee),
          user('alex'),
          today,
          days === null ? null : `${days} days`,
          `a${index}`,
          status,
          key,
        ],
      });
    }
    db.exec(`INSERT INTO task_events (task_id,actor_user_id,action,changes_json)
      SELECT id,created_by_user_id,'created','{}' FROM tasks`);
    for (const [task, name, comment] of [
      [1, 'mina', 'I updated the river crossing on page 4. Can you check the return route?'],
      [1, 'alex', 'I’ll walk that section this afternoon.'],
      [2, 'sam', 'The printer can hold Friday until noon tomorrow.'],
      [4, 'agent', 'I found two entries for rain gear. I’ll check the quantities next.'],
      [8, 'agent', 'All twelve distances are within the rounding tolerance.'],
    ]) {
      db.exec({
        sql: 'INSERT INTO task_comments (task_id,author_user_id,body) SELECT id,?,? FROM tasks WHERE seq=?',
        bind: [user(name), comment, task],
      });
    }
  });
}
