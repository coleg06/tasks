/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const tokensCss = readFileSync(resolve(process.cwd(), 'web/src/styles/tokens.css'), 'utf8');

function extractRuleBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  if (!match?.[1]) {
    throw new Error(`Expected CSS rule block for "${selector}" in web/src/styles/tokens.css`);
  }
  return match[1];
}

describe('viewport shell and hidden-input containment', () => {
  it('contains .switch checkbox inside its own label so clicking cannot scroll the app shell', () => {
    const switchRule = extractRuleBlock(tokensCss, '.switch');
    const switchInputRule = extractRuleBlock(tokensCss, '.switch input');

    expect(switchRule).toMatch(/\bposition:\s*relative\s*;/);
    expect(switchInputRule).toMatch(/\bposition:\s*absolute\s*;/);
    expect(switchInputRule).toMatch(/\binset:\s*0\s*;/);
    expect(switchInputRule).toMatch(/\bwidth:\s*100%\s*;/);
    expect(switchInputRule).toMatch(/\bheight:\s*100%\s*;/);
    expect(switchInputRule).toMatch(/\bmargin:\s*0\s*;/);
  });

  it('contains .event-file-picker file input inside its own label', () => {
    const pickerRule = extractRuleBlock(tokensCss, '.event-file-picker');
    const pickerInputRule = extractRuleBlock(
      tokensCss,
      '.event-asset-form .event-file-picker input',
    );

    expect(pickerRule).toMatch(/\bposition:\s*relative\s*;/);
    expect(pickerInputRule).toMatch(/\bposition:\s*absolute\s*;/);
    expect(pickerInputRule).toMatch(/\btop:\s*0\s*;/);
    expect(pickerInputRule).toMatch(/\bleft:\s*0\s*;/);
  });

  it('uses position: relative and overflow: clip on the fixed-viewport shell containers', () => {
    const shellRule = extractRuleBlock(tokensCss, '.tasks-shell');
    const mainRule = extractRuleBlock(tokensCss, '.tasks-main');
    const sidebarRule = extractRuleBlock(tokensCss, '.tasks-sidebar');
    const contentRule = extractRuleBlock(tokensCss, '.tasks-content');
    const eventPagesRule = extractRuleBlock(
      tokensCss,
      '.events-page,\n.event-intake-page,\n.event-detail-page',
    );

    expect(shellRule).toMatch(/\bposition:\s*relative\s*;/);
    expect(mainRule).toMatch(/\bposition:\s*relative\s*;/);
    expect(sidebarRule).toMatch(/\bposition:\s*relative\s*;/);
    expect(contentRule).toMatch(/\bposition:\s*relative\s*;/);
    expect(eventPagesRule).toMatch(/\bposition:\s*relative\s*;/);
    expect(tokensCss).toMatch(
      /@supports\s*\(overflow:\s*clip\)\s*\{\s*\.tasks-shell,\s*\.tasks-main\s*\{\s*overflow:\s*clip;\s*\}\s*\}/,
    );
  });
});
