import { Tabs } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { Text } from 'react-native';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { PayoutModal } from '../components/PayoutModal';
import { AppProvider, useApp } from '../lib/AppContext';

function Shell() {
  const { me, payoutEvent, dismissPayout } = useApp();
  const lang = me?.user?.language ?? 'en';

  return (
    <>
      <StatusBar style="light" />
      <Tabs
        screenOptions={{
          headerStyle: { backgroundColor: '#002e6e' },
          headerTintColor: '#fff',
          headerTitleStyle: { fontWeight: '800' },
          tabBarActiveTintColor: '#00baf2',
          tabBarInactiveTintColor: '#64748b',
          tabBarStyle: { height: 62, paddingBottom: 8, paddingTop: 6 },
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Moment Cover',
            tabBarLabel: 'Home',
            tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 18 }}>⚡</Text>,
          }}
        />
        <Tabs.Screen
          name="covers"
          options={{
            title: 'My Covers',
            tabBarLabel: 'Covers',
            tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 18 }}>🛡</Text>,
          }}
        />
        <Tabs.Screen
          name="claim"
          options={{
            title: 'File Claim',
            tabBarLabel: 'Claim',
            tabBarIcon: ({ color }) => <Text style={{ color, fontSize: 18 }}>📷</Text>,
          }}
        />
      </Tabs>
      <PayoutModal event={payoutEvent} lang={lang} onClose={dismissPayout} />
    </>
  );
}

export default function RootLayout() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <Shell />
      </AppProvider>
    </ErrorBoundary>
  );
}
