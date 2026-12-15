import { Component, type ReactNode } from "react";

import { defineMessages, useMessages } from "../lib/i18n";
import { ErrorState } from "./states";

const messages = defineMessages(
  {
    page: "这个页面显示失败",
    entry: "这条内容显示失败",
    startup: "这个页面显示失败",
    pageDetail: "显示时遇到了错误。可以重试，或从左栏打开其他页面。",
    entryDetail: "显示时遇到了错误。可以重试，或继续阅读其他内容。",
    startupDetail: "显示时遇到了错误。请重试；若仍然失败，可以重新打开 Catch。",
  },
  {
    page: "This page could not be displayed",
    entry: "This item could not be displayed",
    startup: "This page could not be displayed",
    pageDetail: "An error occurred while displaying this page. Retry or open another page from the sidebar.",
    entryDetail: "An error occurred while displaying this item. Retry or continue reading other content.",
    startupDetail: "An error occurred while displaying this page. Retry, or reopen Catch if it still fails.",
  },
);

interface Props {
  children: ReactNode;
  resetKey: string;
  scope?: "page" | "entry" | "startup";
}

/** Keep render failures local. Error payloads can contain private conversation content. */
class Boundary extends Component<Props, { failed: boolean; resetKey: string }> {
  state = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: { resetKey: string }) {
    return props.resetKey === state.resetKey ? null : { failed: false, resetKey: props.resetKey };
  }

  render() {
    return this.state.failed ? (
      <RenderFailure scope={this.props.scope ?? "page"} retry={() => this.setState({ failed: false })} />
    ) : (
      this.props.children
    );
  }
}

function RenderFailure({ scope, retry }: { scope: NonNullable<Props["scope"]>; retry: () => void }) {
  const t = useMessages(messages);
  return <ErrorState title={t[scope]} detail={t[`${scope}Detail`]} onRetry={retry} />;
}

export { Boundary as RenderBoundary };
