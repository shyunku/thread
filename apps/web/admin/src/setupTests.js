// jest-dom adds custom jest matchers for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import '@testing-library/jest-dom';

// The screen tests find buttons by role, which is slow in jsdom: over the default 5 s on a busy PC.
jest.setTimeout(30000);
