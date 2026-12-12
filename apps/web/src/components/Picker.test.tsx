import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MultiPicker, Picker } from './Picker';

const OPTIONS = [
  { value: 'a', label: 'Alpha', hint: 'Legal' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma' },
];

afterEach(cleanup);

describe('Picker (styled dropdown)', () => {
  it('opens a list, moves with arrow keys and picks with Enter', () => {
    const onChange = vi.fn();
    render(<Picker label="Project" value="a" options={OPTIONS} onChange={onChange} />);
    const button = screen.getByRole('combobox', { name: 'Project Alpha · Legal' });
    expect(button.getAttribute('aria-haspopup')).toBe('listbox');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.textContent).toContain('Alpha');
    expect(button.textContent).toContain('Legal');

    fireEvent.keyDown(button, { key: 'ArrowDown' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('option')).toHaveLength(3);
    expect(screen.getByRole('option', { name: /Alpha/ }).getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(button, { key: 'ArrowDown' });
    fireEvent.keyDown(button, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('picks with a click and closes on Escape without letting Escape reach the box around it', () => {
    const onChange = vi.fn();
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <Picker label="Folder" value="a" options={OPTIONS} onChange={onChange} />
      </div>,
    );
    const button = screen.getByRole('combobox', { name: /^Folder Alpha/ });
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(outer).not.toHaveBeenCalled();

    fireEvent.click(button);
    fireEvent.click(screen.getByRole('option', { name: /Gamma/ }));
    expect(onChange).toHaveBeenCalledWith('c');
  });
});

describe('MultiPicker (dropdown for several choices)', () => {
  function Harness() {
    const [values, setValues] = useState<string[]>(['b']);
    return (
      <MultiPicker
        label="Sources"
        emptyLabel="No sources chosen"
        values={values}
        options={OPTIONS}
        onToggle={(v) =>
          setValues((prev) => (prev.includes(v) ? prev.filter((x) => x !== v) : [...prev, v]))
        }
      />
    );
  }

  it('shows the current choice, stays open while ticking, and closes on Escape', () => {
    render(<Harness />);
    const button = screen.getByRole('combobox', { name: 'Sources: 1 chosen: Beta' });
    expect(button.getAttribute('title')).toBe('Sources: 1 chosen: Beta');
    fireEvent.click(button);
    expect(screen.getByRole('listbox').getAttribute('aria-multiselectable')).toBe('true');
    fireEvent.click(screen.getByRole('option', { name: /Gamma/ }));
    // Still open after a tick; both chosen
    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(screen.getByRole('option', { name: /Gamma/ }).getAttribute('aria-selected')).toBe('true');
    expect(button.textContent).toContain('2 chosen: Beta, Gamma');
    fireEvent.click(screen.getByRole('option', { name: /Beta/ }));
    fireEvent.click(screen.getByRole('option', { name: /Gamma/ }));
    expect(button.textContent).toContain('No sources chosen');
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
