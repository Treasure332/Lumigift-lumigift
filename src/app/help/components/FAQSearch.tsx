'use client';

import { useMemo, useState } from 'react';
import FAQSection from './FAQSection';
import FAQItem from './FAQItem';

export interface FAQEntry {
  question: string;
  answer: string;
}

export interface FAQSectionData {
  title: string;
  items: FAQEntry[];
}

interface FAQSearchProps {
  sections: FAQSectionData[];
  contactSupportHref?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function highlightText(text: string, query: string): React.ReactNode {
  const trimmed = query.trim();
  if (!trimmed) {
    return text;
  }

  const regex = new RegExp(`(${escapeRegExp(trimmed)})`, 'gi');
  const parts = text.split(regex);

  return parts.map((part, index) =>
    regex.test(part) ? (
      <mark key={index} className="rounded bg-yellow-200 px-0.5 text-inherit">
        {part}
      </mark>
    ) : (
      <span key={index}>{part}</span>
    ),
  );
}

export default function FAQSearch({
  sections,
  contactSupportHref = '/contact',
}: FAQSearchProps) {
  const [query, setQuery] = useState('');

  const normalizedQuery = query.trim().toLowerCase();

  const filteredSections = useMemo(() => {
    if (!normalizedQuery) {
      return sections;
    }

    return sections
      .map((section) => ({
        ...section,
        items: section.items.filter(
          (item) =>
            item.question.toLowerCase().includes(normalizedQuery) ||
            item.answer.toLowerCase().includes(normalizedQuery),
        ),
      }))
      .filter((section) => section.items.length > 0);
  }, [sections, normalizedQuery]);

  const resultCount = useMemo(
    () => filteredSections.reduce((total, section) => total + section.items.length, 0),
    [filteredSections],
  );

  const hasResults = resultCount > 0;

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <label htmlFor="faq-search" className="block text-sm font-medium text-gray-900">
          Search frequently asked questions
        </label>
        <input
          id="faq-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search for answers..."
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-base shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          aria-describedby="faq-search-results-count"
        />
      </div>

      <p
        id="faq-search-results-count"
        aria-live="polite"
        role="status"
        className="text-sm text-gray-600"
      >
        {normalizedQuery
          ? `${resultCount} ${resultCount === 1 ? 'result' : 'results'} found`
          : `${resultCount} ${resultCount === 1 ? 'question' : 'questions'} available`}
      </p>

      {hasResults ? (
        <div className="space-y-8">
          {filteredSections.map((section) => (
            <FAQSection key={section.title} title={section.title}>
              {section.items.map((item) => (
                <FAQItem key={item.question} question={highlightText(item.question, query)}>
                  {highlightText(item.answer, query)}
                </FAQItem>
              ))}
            </FAQSection>
          ))}
        </div>
      ) : (
        <div className="rounded-lg border border-gray-200 bg-gray-50 p-6 text-center">
          <h2 className="text-lg font-semibold text-gray-900">No results found</h2>
          <p className="mt-2 text-sm text-gray-600">
            We couldn&apos;t find any answers matching &ldquo;{query.trim()}&rdquo;. Try a
            different search term or reach out to our team.
          </p>
          <a
            href={contactSupportHref}
            className="mt-4 inline-flex items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
          >
            Contact support
          </a>
        </div>
      )}
    </div>
  );
}