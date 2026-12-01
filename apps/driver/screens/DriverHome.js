import { useEffect, useRef, useState } from 'react';
import { Image, StyleSheet, Text, TouchableOpacity, View, FlatList, ActivityIndicator, Linking, ScrollView, BackHandler, TextInput, Platform, Alert } from 'react-native';
import * as Location from 'expo-location';
import { theme, whatsappUrl, themedStyles, agendaUrl, transportUrl, TRANSPORT_LABELS, chooseVehicle, byDate } from '@app-rennesvtc/shared';
import { supabase } from '../lib/supabase';
import DriverSettings from './DriverSettings';
import CreateRide from './CreateRide';
import RideMiniMap from './RideMiniMap';
import RideCalendar, { dayKey } from './RideCalendar';
import RideNotes from './RideNotes';
import RideChat from './RideChat';
import WelcomeTablet from './WelcomeTablet';
import OfferBanner from './OfferBanner';
import EndRide from './EndRide';
import StopsCard, { nextStopIndex } from './StopsCard';
import { ActionRow, Btn, Card, LinkRow, Pill, RideHeader, RouteBlock, SectionLabel, TabPill } from '../ui';
import { Icon } from '../icons';

// " · 3 ans" a afficher a cote du pictogramme siege enfant ("3, 7" -> " · 3, 7 ans").
const agesLabel = (ages) => {
  const t = (ages ?? '').trim();
  if (!t) return '';
  return ' · ' + (/ans|an|mois/i.test(t) ? t : t + ' ans');
};

const STEP_LABELS = { not_started: 'A venir', en_route: 'En route', on_site: 'Sur place', on_board: 'Passager a bord', dropped: 'Passager depose', completed: 'Terminee', no_show: 'Non presentation' };
const IN_PROGRESS_STEPS = ['en_route', 'on_site', 'on_board', 'dropped'];

const PAYMENT_LABELS = {
  carte_a_bord: 'CB a bord',
  especes: 'Especes',
  compte: 'En compte',
};

const SERVICE_LABELS = {
  trajet_simple: 'Trajet simple',
  mise_a_disposition: 'Mise a disposition',
  forfait: 'Forfait',
};

const VEHICLE_LABELS = { confort: 'Confort', affaires: 'Affaires', van: 'Van' };
const LEG_LABELS = { aller: 'Trajet aller', retour: 'Trajet retour' }; // aller-retour scinde en deux courses

function formatRideDateTime(scheduledAt) {
  if (!scheduledAt) return 'Des que possible';
  const d = new Date(scheduledAt);
  return d.toLocaleDateString('fr-FR') + ' a ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

export default function DriverHome({ session, view = 'courses', onHeader, unread }) {
  const [welcomeFor, setWelcomeFor] = useState(null);
  return (
    <>
      <DriverHomeInner session={session} view={view} onHeader={onHeader} setWelcomeFor={setWelcomeFor} unread={unread} />
      {welcomeFor ? <WelcomeTablet rideId={welcomeFor} token={session.access_token} onClose={() => setWelcomeFor(null)} /> : null}
    </>
  );
}

function DriverHomeInner({ session, view, onHeader, setWelcomeFor, unread }) {
  const [vehicleCategory, setVehicleCategory] = useState(undefined); // undefined = chargement initial
  const [myVehicles, setMyVehicles] = useState([]); // vehicules affectes a ce chauffeur
  const [permissions, setPermissions] = useState({ can_create_rides: false, is_owner: false });
  const [onlineStatus, setOnlineStatus] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showCreateRide, setShowCreateRide] = useState(false);
  const [activeRide, setActiveRide] = useState(undefined);
  const [pendingRides, setPendingRides] = useState([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [clientInfo, setClientInfo] = useState(null);
  const [categories, setCategories] = useState([]); // toutes les gammes du chauffeur
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [colleagues, setColleagues] = useState([]);
  const [releaseTarget, setReleaseTarget] = useState('all'); // 'all' ou id d'un collegue
  const [releasing, setReleasing] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [priceEditing, setPriceEditing] = useState(null); // id de la reservation dont le tarif est en cours de modification
  const [newPrice, setNewPrice] = useState('');
  const locationSubscription = useRef(null);
  const [myRides, setMyRides] = useState([]); // toutes mes courses acceptees
  const [sharedRides, setSharedRides] = useState([]); // missions partagees : je suis chauffeur supplementaire (lecture seule)
  const [tab, setTab] = useState('available'); // 'available' | 'upcoming'
  const [selectedDay, setSelectedDay] = useState(null);
  const [showUpcoming, setShowUpcoming] = useState(false); // pendant une course : afficher mes reservations a venir
  const [chatFor, setChatFor] = useState(null); // onglet Messages : course dont la conversation est ouverte
  const [doneRide, setDoneRide] = useState(null); // course qui vient d'etre terminee (ecran de fin)
  const openChatUnread = unread?.parCourse[chatFor] ?? 0;
  useEffect(() => { if (view === 'messages' && chatFor && openChatUnread) unread.markSeen(chatFor); }, [view, chatFor, openChatUnread]);
  const selectedRef = useRef(null); // course ouverte depuis « Mes reservations » (lue par refresh, qui tourne dans un intervalle)
  const openRide = (id) => { selectedRef.current = id; refresh(); };

  // Une course en cours, une course proposee ou la liste des reservations : l'en-tete de l'appli se reduit pour laisser la place.
  const headerTitle = activeRide ? 'Course en cours' : pendingRides.length > 0 ? 'Nouvelle course' : tab === 'upcoming' ? 'Mes réservations' : '';
  useEffect(() => { onHeader?.({ compact: !!headerTitle, title: headerTitle }); }, [headerTitle]);

  async function refresh() {
    const { data: mine } = await supabase
      .from('rides')
      .select('id, pickup_address, dropoff_address, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, payment_method, service_type, price, ride_step, scheduled_at, passenger_count, luggage_count, child_seats, booster_seats, child_ages, client_note, driver_note, vehicle_category, leg, stop_addresses, step_times, tracking_token, duration_hours, transport_type, transport_number')
      .eq('driver_id', session.user.id)
      .eq('status', 'accepted')
      .order('scheduled_at', { ascending: true, nullsFirst: true });
    const list = mine ?? [];
    setMyRides(list);
    const { data: shared } = await supabase
      .from('rides')
      .select('id, pickup_address, dropoff_address, status, service_type, price, scheduled_at, passenger_count, payment_method, leg, stop_addresses, tracking_token, duration_hours, transport_type, transport_number')
      .contains('extra_driver_ids', [session.user.id])
      .eq('status', 'accepted')
      .order('scheduled_at', { ascending: true, nullsFirst: true });
    setSharedRides(shared ?? []);
    // Course en cours : celle commencee, sinon la prochaine si elle est imminente (ou immediate), sinon celle ouverte depuis « Mes reservations ».
    const soon = Date.now() + 90 * 60000;
    const active =
      list.find((r) => IN_PROGRESS_STEPS.includes(r.ride_step)) ??
      list.find((r) => !r.scheduled_at || new Date(r.scheduled_at).getTime() <= soon) ??
      list.find((r) => r.id === selectedRef.current) ??
      null;
    setActiveRide(active);

    if (!active) {
      const { data: pending } = await supabase
        .from('rides')
        .select('id, pickup_address, dropoff_address, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, status, payment_method, service_type, price, scheduled_at, created_at, passenger_count, luggage_count, child_seats, booster_seats, child_ages, client_note, driver_note, declined_by, leg, tracking_token, transport_type, transport_number')
        .eq('status', 'dispatched')
        .order('created_at', { ascending: true });
      // Les courses que j'ai refusees ne reviennent plus dans ma liste.
      setPendingRides((pending ?? []).filter((r) => !(r.declined_by ?? []).includes(session.user.id)));
    }
  }

  async function fetchProfile() {
    const { data } = await supabase
      .from('profiles')
      .select('vehicle_category, vehicle_categories, can_create_rides, can_edit_price, is_owner, online_status')
      .eq('id', session.user.id)
      .single();
    setVehicleCategory(data?.vehicle_category ?? null);
    setCategories(data?.vehicle_categories ?? (data?.vehicle_category ? [data.vehicle_category] : []));
    setPermissions({ can_create_rides: !!(data?.can_create_rides || data?.is_owner), can_edit_price: !!(data?.can_edit_price || data?.is_owner), is_owner: !!data?.is_owner });
    setOnlineStatus(!!data?.online_status);
  }

  useEffect(() => {
    fetchProfile();
    supabase
      .from('vehicles')
      .select('display_name, vehicle_category, active, photo_url')
      .eq('driver_id', session.user.id)
      .order('created_at', { ascending: true })
      .then(({ data }) => setMyVehicles(data ?? []));
  }, []);

  // Tant que le chauffeur est en ligne, transmet periodiquement sa position
  // pour que l'admin le voie sur la carte meme hors course.
  useEffect(() => {
    if (!onlineStatus) return;
    async function pingLocation() {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return;
      const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      await supabase
        .from('profiles')
        .update({ last_lat: position.coords.latitude, last_lng: position.coords.longitude })
        .eq('id', session.user.id);
    }
    pingLocation();
    const interval = setInterval(pingLocation, 60000);
    return () => clearInterval(interval);
  }, [onlineStatus]);

  useEffect(() => {
    if (!vehicleCategory) return;
    refresh();
    const interval = setInterval(refresh, 3000);
    return () => clearInterval(interval);
  }, [vehicleCategory]);

  // Envoie la position GPS du chauffeur uniquement une fois en route (jamais avant), pour le suivi cote client.
  useEffect(() => {
    async function startTracking() {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return;
      locationSubscription.current = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.Balanced, timeInterval: 5000, distanceInterval: 20 },
        (position) => {
          supabase
            .from('rides')
            .update({
              driver_lat: position.coords.latitude,
              driver_lng: position.coords.longitude,
            })
            .eq('id', activeRide.id)
            .eq('driver_id', session.user.id)
            .then(() => {});
        }
      );
    }

    if (activeRide && ['en_route', 'on_site', 'on_board'].includes(activeRide.ride_step)) {
      startTracking();
    }
    return () => {
      locationSubscription.current?.remove();
      locationSubscription.current = null;
    };
  }, [activeRide?.id, activeRide?.ride_step]);

  // Une nouvelle course en cours ramene toujours sur son ecran.
  useEffect(() => setShowUpcoming(false), [activeRide?.id]);

  // Coordonnees du client, recuperees via le backend une fois la course acceptee.
  useEffect(() => {
    setClientInfo(null);
    if (!activeRide?.id) return;
    fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL}/driver/ride-client/${activeRide.id}`, {
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(setClientInfo)
      .catch(() => {});
  }, [activeRide?.id]);

  // Bouton Retour d'Android : ferme l'ecran ouvert (saisie, reglages) au lieu de quitter l'app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showCreateRide) { setShowCreateRide(false); return true; }
      if (showSettings) { setShowSettings(false); return true; }
      if (selectedRef.current) { selectedRef.current = null; refresh(); return true; }
      return false;
    });
    return () => sub.remove();
  }, [showCreateRide, showSettings]);

  async function openRelease() {
    setReleaseOpen(true);
    setReleaseTarget('all');
    try {
      const res = await fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL}/driver/colleagues`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (res.ok) setColleagues((await res.json()).filter((c) => !c.isMe));
    } catch (e) {}
  }

  async function handleRelease() {
    setReleasing(true);
    setErrorMsg('');
    try {
      const res = await fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL}/driver/rides/${activeRide.id}/release`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ assignTo: releaseTarget }),
      });
      if (!res.ok) setErrorMsg((await res.json()).error ?? 'Erreur du serveur');
    } catch (e) {
      setErrorMsg('Connexion au serveur impossible.');
    }
    setReleasing(false);
    setReleaseOpen(false);
    refresh();
  }

  // Course en dispatch : la passer a un collegue (« Dispatcher ») ou la refuser.
  const [forwardFor, setForwardFor] = useState(null);

  async function openForward(rideId) {
    setForwardFor(rideId);
    setReleaseTarget('all');
    try {
      const res = await fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL}/driver/colleagues`, { headers: { Authorization: `Bearer ${session.access_token}` } });
      if (res.ok) setColleagues((await res.json()).filter((c) => !c.isMe));
    } catch (e) {}
  }

  async function postRideAction(rideId, action, body) {
    setErrorMsg('');
    try {
      const res = await fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL}/driver/rides/${rideId}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify(body ?? {}),
      });
      if (!res.ok) setErrorMsg((await res.json().catch(() => ({}))).error ?? 'Erreur du serveur');
    } catch (e) {
      setErrorMsg('Connexion au serveur impossible.');
    }
    setForwardFor(null);
    refresh();
  }

  function handleDecline(rideId) {
    Alert.alert('Refuser cette course ?', 'Elle disparaitra de votre liste et vous ne serez plus relance.', [
      { text: 'Annuler', style: 'cancel' },
      { text: 'Refuser', style: 'destructive', onPress: () => postRideAction(rideId, 'decline') },
    ]);
  }

  async function handleAccept(rideId) {
    setErrorMsg('');
    const { data, error } = await supabase
      .from('rides')
      .update({ driver_id: session.user.id, status: 'accepted' })
      .eq('id', rideId)
      .eq('status', 'dispatched')
      .select();

    if (error) {
      setErrorMsg(error.message);
      return;
    }
    if (!data || data.length === 0) {
      setErrorMsg('Cette course vient d’etre acceptee par un autre chauffeur.');
    } else {
      fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL}/notify/accepted`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ rideId }),
      }).catch(() => {});
    }
    refresh();
  }

  // Previent le client du changement d'etape (notification push).
  function notifyStep(rideId, step) {
    fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL}/notify/step`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ rideId, step }),
    }).catch(() => {});
  }

  async function handleComplete() {
    const { error } = await supabase
      .from('rides')
      .update({ status: 'completed', ride_step: 'completed' })
      .eq('id', activeRide.id)
      .eq('driver_id', session.user.id);
    if (!error) setDoneRide({ ...activeRide, step_times: { ...(activeRide.step_times ?? {}), dropped: (activeRide.step_times ?? {}).dropped ?? new Date().toISOString() } });
    notifyStep(activeRide.id, 'completed');
    refresh();
  }

  // Passager absent a l'arrivee : la course est cloturee pour non-presentation (le client et le donneur d'ordre sont prevenus).
  function handleNoShow() {
    Alert.alert('Passager absent ?', 'La course sera cloturee pour non-presentation et le client en sera informe.', [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Cloturer (no show)',
        style: 'destructive',
        onPress: async () => {
          const { error } = await supabase.from('rides').update({ status: 'completed', ride_step: 'no_show' }).eq('id', activeRide.id).eq('driver_id', session.user.id);
          if (error) {
            setErrorMsg(error.message);
            return;
          }
          notifyStep(activeRide.id, 'no_show');
          refresh();
        },
      },
    ]);
  }

  async function handleAdvanceStep(nextStep) {
    await supabase
      .from('rides')
      .update({ ride_step: nextStep })
      .eq('id', activeRide.id)
      .eq('driver_id', session.user.id);
    notifyStep(activeRide.id, nextStep);
    refresh();
  }

  // Ouvre l'appli SMS du telephone avec le message pret : le chauffeur n'a qu'a appuyer sur Envoyer (gratuit, forfait du chauffeur).
  function handleArrivalSms() {
    const body = 'Bonjour,\n\nVotre chauffeur est bien arrivé sur place et vous attend.\n\nN’hésitez pas à le contacter directement à ce numéro pour toute question ou tout besoin concernant votre réservation en cours.\n\nNous vous souhaitons un agréable trajet.\n\nL’équipe Rennes VTC';
    Linking.openURL(`sms:${clientInfo.phone}${Platform.OS === 'ios' ? '&' : '?'}body=${encodeURIComponent(body)}`);
  }

  // Apres "Je suis sur place" on guide vers la destination ; avant, vers le depart.
  // En course avec des arrets : on guide d'abord vers le prochain arret (par son adresse), puis vers la destination.
  function navTarget() {
    const stop = activeRide.ride_step === 'on_board' ? nextStopIndex(activeRide) : -1;
    if (stop >= 0) return { query: activeRide.stop_addresses[stop], label: `l'arret ${stop + 1}` };
    return ['on_site', 'on_board'].includes(activeRide.ride_step)
      ? { lat: activeRide.dropoff_lat, lng: activeRide.dropoff_lng, label: 'la destination' }
      : { lat: activeRide.pickup_lat, lng: activeRide.pickup_lng, label: 'le depart' };
  }

  function handleNavigate(app) {
    const { lat, lng, query } = navTarget();
    const q = encodeURIComponent(query ?? '');
    const urls = query ? {
      waze: `https://waze.com/ul?q=${q}&navigate=yes`,
      google: `https://www.google.com/maps/dir/?api=1&destination=${q}`,
      other: `geo:0,0?q=${q}`,
    } : {
      waze: `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`,
      google: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`,
      other: `geo:${lat},${lng}?q=${lat},${lng}`, // Android propose alors tous les GPS installes
    };
    setNavOpen(false);
    Linking.openURL(urls[app]).catch(() => Linking.openURL(urls.google));
  }

  async function handleSavePrice(ride) {
    const value = parseFloat(newPrice.replace(',', '.'));
    if (isNaN(value) || value < 0) {
      setErrorMsg('Saisissez un tarif valide.');
      return;
    }
    setErrorMsg('');
    const { error } = await supabase.from('rides').update({ price: value }).eq('id', ride.id).eq('driver_id', session.user.id);
    if (error) {
      setErrorMsg(error.message);
      return;
    }
    // Previent le client du nouveau tarif (push + email).
    fetch(`${process.env.EXPO_PUBLIC_BACKEND_URL}/notify/price`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ rideId: ride.id, oldPrice: ride.price }),
    }).catch(() => {});
    setPriceEditing(null);
    refresh();
  }

  // Le proprietaire peut corriger la gamme d'une course, meme deja acceptee.
  async function handleChangeCategory(category) {
    if (category === activeRide.vehicle_category) return;
    const { error } = await supabase.from('rides').update({ vehicle_category: category }).eq('id', activeRide.id);
    if (error) setErrorMsg(error.message);
    else refresh();
  }

  function handleDownloadBonCommande() {
    const url = `${process.env.EXPO_PUBLIC_BACKEND_URL}/driver/bon-commande/${activeRide.id}?token=${session.access_token}`;
    Linking.openURL(url);
  }

  if (vehicleCategory === undefined) {
    return <ActivityIndicator style={styles.container} color={theme.colors.accent} />;
  }

  if (!vehicleCategory || showSettings) {
    return (
      <DriverSettings
        session={session}
        currentCategory={vehicleCategory}
        onSaved={(category) => {
          setVehicleCategory(category);
          fetchProfile();
          setShowSettings(false);
        }}
      />
    );
  }

  if (showCreateRide) {
    return (
      <CreateRide
        session={session}
        vehicleCategory={vehicleCategory}
        categories={categories}
        canEditPrice={permissions.can_edit_price}
        onCancel={() => setShowCreateRide(false)}
        onDone={() => {
          setShowCreateRide(false);
          refresh();
        }}
      />
    );
  }

  if (activeRide === undefined) {
    return <ActivityIndicator style={styles.container} color={theme.colors.accent} />;
  }

  const dayMatch = (r) => !selectedDay || (r.scheduled_at && dayKey(new Date(r.scheduled_at)) === selectedDay);
  // Liste « Mes reservations a venir » : meme contenu hors course et pendant une course (onglet du haut).
  const upcomingList = () => (
    <ScrollView style={styles.list} contentContainerStyle={{ gap: 14, paddingBottom: 24 }}>
              <RideCalendar rides={myRides} selectedDay={selectedDay} onSelectDay={setSelectedDay} />
              {myRides.filter(dayMatch).length === 0 && sharedRides.filter(dayMatch).length === 0 ? (
                <Card>
                  <Text style={styles.clientName}>{selectedDay ? 'Aucune réservation ce jour-là' : 'Aucune réservation à venir'}</Text>
                  <Text style={styles.mutedSmall}>Les courses que vous acceptez pour plus tard apparaissent ici.</Text>
                </Card>
              ) : (
                byDate([...myRides, ...sharedRides.map((r) => ({ ...r, shared: true }))].filter(dayMatch)).map((item) => (item.shared ? (
                <Card key={item.id}>
                  <Pill highlight>Mission partagée : le chauffeur principal gère les étapes</Pill>
                  <RideHeader when={formatRideDateTime(item.scheduled_at)} price={item.price} />
                  <View style={styles.pillRow}>
                    {item.leg ? <Pill highlight>{LEG_LABELS[item.leg]}</Pill> : null}
                    <Pill>{SERVICE_LABELS[item.service_type]}</Pill>
                    <Pill icon="users">{item.passenger_count ?? 1}</Pill>
                    <Pill icon="card">{PAYMENT_LABELS[item.payment_method]}</Pill>
                  </View>
                  <RouteBlock pickup={item.pickup_address} dropoff={item.dropoff_address} />
                  <AgendaLink ride={item} />
                  <FollowTransport ride={item} />
                  <RideNotes session={session} rideId={item.id} />
                  <Btn title="Tablette d'accueil" variant="secondary" onPress={() => setWelcomeFor(item.id)} />
                  <Btn title="Bon de commande" variant="secondary" onPress={() => Linking.openURL(`${process.env.EXPO_PUBLIC_BACKEND_URL}/driver/bon-commande/${item.id}?token=${session.access_token}`)} />
                </Card>
                ) : (
                    <Card key={item.id}>
                      <RideHeader when={formatRideDateTime(item.scheduled_at)} price={item.price} />
                      <View style={styles.pillRow}>
                        {item.leg ? <Pill highlight>{LEG_LABELS[item.leg]}</Pill> : null}
                        <Pill>{SERVICE_LABELS[item.service_type]}</Pill>
                        <Pill icon="users">{item.passenger_count ?? 1}</Pill>
                        <Pill icon="card">{PAYMENT_LABELS[item.payment_method]}</Pill>
                      </View>
                      <RouteBlock pickup={item.pickup_address} dropoff={item.dropoff_address} />
                      <VehicleBlock vehicles={myVehicles} category={item.vehicle_category} />
                      <AgendaLink ride={item} />
                      <FollowTransport ride={item} />
                      {item.driver_note ? <ClientNote title="Note de Rennes VTC" text={item.driver_note} /> : null}
                      <RideNotes session={session} rideId={item.id} />
                      {permissions.can_edit_price ? (
                        priceEditing === item.id ? (
                          <View style={{ gap: 8 }}>
                            <TextInput style={styles.priceInput} value={newPrice} onChangeText={setNewPrice} keyboardType="decimal-pad" placeholder="Nouveau tarif en euros" placeholderTextColor={theme.colors.textMuted} />
                            <View style={styles.contactRow}>
                              <View style={{ flex: 1 }}><Btn title="Enregistrer" onPress={() => handleSavePrice(item)} /></View>
                              <View style={{ flex: 1 }}><Btn title="Annuler" variant="secondary" onPress={() => setPriceEditing(null)} /></View>
                            </View>
                          </View>
                        ) : (
                          <Btn title="Modifier le tarif" variant="secondary" icon="calendar" chevron onPress={() => { setNewPrice(String(item.price ?? '')); setPriceEditing(item.id); }} />
                        )
                      ) : null}
                      <Btn title="Tablette d'accueil" variant="secondary" icon="tablet" chevron onPress={() => setWelcomeFor(item.id)} />
                      {!activeRide ? (
                        <Btn title="Ouvrir la course" icon="eye" chevron onPress={() => openRide(item.id)} />
                      ) : item.id === activeRide.id ? (
                        <Btn title="Revenir à la course en cours" chevron onPress={() => setShowUpcoming(false)} />
                      ) : (
                        <Btn title="Bon de commande" variant="secondary" onPress={() => Linking.openURL(`${process.env.EXPO_PUBLIC_BACKEND_URL}/driver/bon-commande/${item.id}?token=${session.access_token}`)} />
                      )}
                    </Card>
                )))
              )}
            </ScrollView>
  );

  // Onglets de la barre du bas (Calendrier, Carte, Messages) : meme donnees, autre presentation. L'ecran Courses reste le comportement habituel.
  if (view === 'calendar') {
    return (
      <View style={styles.activeScreen}>
        <View style={[styles.listScreen, { gap: 14 }]}>{upcomingList()}</View>
      </View>
    );
  }
  if (view === 'map') {
    const mapRide = activeRide ?? myRides[0] ?? null;
    return (
      <ScrollView style={styles.activeScreen} contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24 }}>
        <Text style={styles.title}>Carte</Text>
        {!mapRide ? (
          <Card>
            <Text style={styles.clientName}>Aucune course à afficher</Text>
            <Text style={styles.mutedSmall}>Le trajet de votre course en cours, ou de votre prochaine réservation, apparaît ici.</Text>
          </Card>
        ) : (
          <Card>
            <RideHeader when={formatRideDateTime(mapRide.scheduled_at)} price={mapRide.price} />
            <RideMiniMap pickupLat={mapRide.pickup_lat} pickupLng={mapRide.pickup_lng} dropoffLat={mapRide.dropoff_lat} dropoffLng={mapRide.dropoff_lng} />
            <RouteBlock pickup={mapRide.pickup_address} dropoff={mapRide.dropoff_address} />
            {activeRide && mapRide.id === activeRide.id ? (
              <>
                <Btn title={`Naviguer vers ${navTarget().label}`} onPress={() => setNavOpen(true)} />
                {navOpen ? (
                  <View style={{ gap: 8 }}>
                    <SectionLabel>Choisir mon GPS</SectionLabel>
                    <Btn title="Waze" onPress={() => handleNavigate('waze')} />
                    <Btn title="Google Maps" variant="secondary" onPress={() => handleNavigate('google')} />
                    <Btn title="Autre application GPS" variant="secondary" onPress={() => handleNavigate('other')} />
                    <Btn title="Annuler" variant="secondary" onPress={() => setNavOpen(false)} />
                  </View>
                ) : null}
              </>
            ) : (
              <Btn title="Ouvrir la course" chevron onPress={() => { openRide(mapRide.id); }} />
            )}
          </Card>
        )}
      </ScrollView>
    );
  }
  if (view === 'messages') {
    return (
      <ScrollView style={styles.activeScreen} contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24 }}>
        <Text style={styles.title}>Messages</Text>
        {myRides.length === 0 ? (
          <Card>
            <Text style={styles.clientName}>Aucune conversation</Text>
            <Text style={styles.mutedSmall}>La conversation avec le client s'ouvre dès que vous avez accepté une course.</Text>
          </Card>
        ) : (
          myRides.map((item) => (
            <Card key={item.id}>
              <RideHeader when={formatRideDateTime(item.scheduled_at)} price={item.price} />
              <RouteBlock pickup={item.pickup_address} dropoff={item.dropoff_address} />
              {unread?.parCourse[item.id] ? <Pill highlight>{unread.parCourse[item.id] > 1 ? `${unread.parCourse[item.id]} nouveaux messages` : 'Nouveau message'}</Pill> : null}
              <Btn title={chatFor === item.id ? 'Fermer la conversation' : 'Ouvrir la conversation'} variant="secondary" onPress={() => setChatFor(chatFor === item.id ? null : item.id)} />
              {chatFor === item.id ? <RideChat session={session} rideId={item.id} me="chauffeur" /> : null}
            </Card>
          ))
        )}
      </ScrollView>
    );
  }

  if (activeRide) {
    const seats = (activeRide.child_seats ?? 0) > 0 || (activeRide.booster_seats ?? 0) > 0;
    const mad = activeRide.service_type === 'mise_a_disposition';
    const upcomingCount = myRides.filter((r) => r.id !== activeRide.id).length + sharedRides.length;
    const topTabs = (
      <>
        <View style={[styles.tabRow, { paddingHorizontal: 16, paddingTop: 8 }]}>
          <TabPill icon="car" active={!showUpcoming} label="Course en cours" onPress={() => setShowUpcoming(false)} />
          <TabPill icon="calendar" active={showUpcoming} label={`Mes réservations à venir (${upcomingCount})`} onPress={() => setShowUpcoming(true)} />
        </View>
        {/* La saisie reste possible pendant une course (la position continue d'etre envoyee). */}
        {permissions.can_create_rides ? (
          <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
            <ActionRow title="Saisir une réservation" onPress={() => setShowCreateRide(true)} />
          </View>
        ) : null}
      </>
    );
    if (showUpcoming) {
      return (
        <View style={styles.activeScreen}>
          {topTabs}
          <View style={[styles.listScreen, { gap: 14 }]}>{upcomingList()}</View>
        </View>
      );
    }
    return (
      <View style={styles.activeScreen}>
      {topTabs}
      <ScrollView style={styles.scroll} contentContainerStyle={styles.activeContent}>
        {selectedRef.current === activeRide.id && !IN_PROGRESS_STEPS.includes(activeRide.ride_step) ? (
          <TouchableOpacity onPress={() => { selectedRef.current = null; refresh(); }}>
            <Text style={styles.link}>← Mes réservations à venir</Text>
          </TouchableOpacity>
        ) : null}
        <View style={styles.titleRow}>
          <Text style={styles.title}>Course en cours</Text>
          <Pill highlight>{STEP_LABELS[activeRide.ride_step ?? 'not_started']}</Pill>
        </View>

        <Card>
          <View style={styles.rowBetween}>
            <SectionLabel>Prix</SectionLabel>
            <Text style={styles.bigPrice}>{activeRide.price != null ? `${Number(activeRide.price).toFixed(2)} €` : '-'}</Text>
          </View>
          <View style={styles.rowBetween}>
            <SectionLabel>Client</SectionLabel>
            <Text style={styles.clientName}>{clientInfo?.name ?? 'Non renseigne'}</Text>
          </View>
          <View style={styles.pillRow}>
            {activeRide.leg ? <Pill highlight>{LEG_LABELS[activeRide.leg]}</Pill> : null}
            <Pill>{SERVICE_LABELS[activeRide.service_type]}</Pill>
            <Pill>{PAYMENT_LABELS[activeRide.payment_method]}</Pill>
            {activeRide.vehicle_category && !permissions.is_owner ? <Pill>Gamme {VEHICLE_LABELS[activeRide.vehicle_category]}</Pill> : null}
          </View>
          {permissions.is_owner ? (
            <View style={styles.pillRow}>
              {Object.entries(VEHICLE_LABELS).map(([value, label]) => (
                <TouchableOpacity key={value} onPress={() => handleChangeCategory(value)}>
                  <Pill highlight={activeRide.vehicle_category === value}>{label}</Pill>
                </TouchableOpacity>
              ))}
            </View>
          ) : null}
          <View style={styles.pillRow}>
            <Pill>👥 {activeRide.passenger_count ?? 1} passager(s)</Pill>
            <Pill>🧳 {activeRide.luggage_count ?? 0} bagage(s)</Pill>
            {activeRide.child_seats > 0 ? <Pill highlight>👶 Siege auto x{activeRide.child_seats}{agesLabel(activeRide.child_ages)}</Pill> : null}
            {activeRide.booster_seats > 0 ? <Pill highlight>🧒 Rehausseur x{activeRide.booster_seats}{agesLabel(activeRide.child_ages)}</Pill> : null}
          </View>
          {!seats ? <Text style={styles.mutedSmall}>Aucun siege enfant demande.</Text> : null}
          {activeRide.client_note ? <ClientNote text={activeRide.client_note} /> : null}
          {activeRide.driver_note ? <ClientNote title="Note de Rennes VTC" text={activeRide.driver_note} /> : null}
          <RideNotes session={session} rideId={activeRide.id} />
        </Card>

        <Card>
          <RouteBlock pickup={activeRide.pickup_address} dropoff={activeRide.dropoff_address} />
          <AgendaLink ride={activeRide} />
          <FollowTransport ride={activeRide} />
          {!navOpen ? (
            <Btn title={`Naviguer vers ${navTarget().label}`} onPress={() => setNavOpen(true)} />
          ) : (
            <View style={{ gap: 10 }}>
              <SectionLabel>Choisir mon GPS</SectionLabel>
              <Btn title="Waze" onPress={() => handleNavigate('waze')} />
              <Btn title="Google Maps" variant="secondary" onPress={() => handleNavigate('google')} />
              <Btn title="Autre application GPS" variant="secondary" onPress={() => handleNavigate('other')} />
              <Btn title="Annuler" variant="secondary" onPress={() => setNavOpen(false)} />
            </View>
          )}
        </Card>

        {(activeRide.stop_addresses ?? []).length && activeRide.ride_step === 'on_board' ? <StopsCard ride={activeRide} session={session} onChanged={refresh} /> : null}

        {clientInfo ? (
          <Card>
            <SectionLabel>Client</SectionLabel>
            <Text style={styles.clientName}>{clientInfo.name ?? 'Non renseigne'}</Text>
            <Text style={styles.mutedSmall}>{clientInfo.phone ?? 'Telephone non renseigne'}</Text>
            {clientInfo.phone ? (
              <View style={styles.contactRow}>
                <View style={{ flex: 1 }}>
                  <Btn title="Appeler" onPress={() => Linking.openURL(`tel:${clientInfo.phone}`)} />
                </View>
                <View style={{ flex: 1 }}>
                  <Btn title="WhatsApp" variant="whatsapp" onPress={() => Linking.openURL(whatsappUrl(clientInfo.phone))} />
                </View>
              </View>
            ) : null}
          </Card>
        ) : null}

        <Card>
          <RideChat session={session} rideId={activeRide.id} me="chauffeur" />
        </Card>

        <Btn title="Telecharger le bon de commande" variant="secondary" onPress={handleDownloadBonCommande} />
        <Btn title="Tablette d'accueil" variant="secondary" onPress={() => setWelcomeFor(activeRide.id)} />
        {errorMsg ? <Text style={styles.error}>{errorMsg}</Text> : null}
        {!releaseOpen ? (
          <Btn title="Me desister / dispatcher la course" variant="secondary" onPress={openRelease} />
        ) : (
          <Card>
            <SectionLabel>Remettre la course en dispatch</SectionLabel>
            {[{ id: 'all', label: 'Tous les chauffeurs de ma gamme' }, ...colleagues.map((c) => ({ id: c.id, label: `${c.name} - ${VEHICLE_LABELS[c.vehicle_category] ?? c.vehicle_category}${c.online ? ' (en ligne)' : ''}` }))].map((opt) => (
              <TouchableOpacity key={opt.id} style={[styles.releaseOption, releaseTarget === opt.id && styles.releaseOptionSelected]} onPress={() => setReleaseTarget(opt.id)}>
                <Text style={releaseTarget === opt.id ? styles.releaseTextSelected : styles.releaseText}>{opt.label}</Text>
              </TouchableOpacity>
            ))}
            <Btn title={releasing ? 'Envoi...' : 'Confirmer le dispatch'} onPress={handleRelease} disabled={releasing} />
            <Btn title="Annuler" variant="secondary" onPress={() => setReleaseOpen(false)} />
          </Card>
        )}
      </ScrollView>
      <View style={styles.actionBar}>
        {activeRide.ride_step === 'on_site' && clientInfo?.phone ? <Btn title="Prevenir le client par SMS" variant="secondary" onPress={handleArrivalSms} /> : null}
        {(activeRide.ride_step ?? 'not_started') === 'not_started' && <Btn title="Je suis en route" onPress={() => handleAdvanceStep('en_route')} />}
        {activeRide.ride_step === 'en_route' && <Btn title="Je suis arrive" onPress={() => handleAdvanceStep('on_site')} />}
        {activeRide.ride_step === 'on_site' && <Btn title={mad ? 'Demarrer la mission' : 'Passager a bord'} onPress={() => handleAdvanceStep('on_board')} />}
        {activeRide.ride_step === 'on_site' && <Btn title="Passager absent (no show)" variant="secondary" onPress={handleNoShow} />}
        {activeRide.ride_step === 'on_board' && <Btn title={mad ? 'Fin de la mission' : 'Passager depose'} onPress={() => handleAdvanceStep('dropped')} />}
        {activeRide.ride_step === 'dropped' && <Btn title={mad ? 'Terminer la mission' : 'Terminer la course'} onPress={handleComplete} />}
      </View>
      </View>
    );
  }

  return (
    <View style={styles.listScreen}>
      {doneRide ? <EndRide ride={doneRide} onClose={() => setDoneRide(null)} /> : null}
      <View style={styles.tabRow}>
        <TabPill icon="car" active={tab === 'available'} label={`Courses disponibles (${pendingRides.length})`} onPress={() => setTab('available')} />
        <TabPill icon="calendar" active={tab === 'upcoming'} label={`Mes réservations à venir (${myRides.length + sharedRides.length})`} onPress={() => setTab('upcoming')} />
      </View>
      {permissions.can_create_rides ? <ActionRow title="Saisir une réservation" onPress={() => setShowCreateRide(true)} /> : null}
      {errorMsg ? <Text style={styles.error}>{errorMsg}</Text> : null}
      {tab === 'upcoming' ? (
        upcomingList()
      ) : pendingRides.length === 0 ? (
        <Card>
          <Text style={styles.clientName}>Aucune course pour le moment</Text>
          <Text style={styles.mutedSmall}>Les nouvelles courses de votre gamme apparaissent ici automatiquement.</Text>
        </Card>
      ) : (
        <FlatList
          style={styles.list}
          contentContainerStyle={{ gap: 14, paddingBottom: 24 }}
          data={pendingRides}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <Card glow>
              <OfferBanner />
              <RideHeader when={formatRideDateTime(item.scheduled_at)} price={item.price} />
              <View style={styles.pillRow}>
                {item.leg ? <Pill highlight>{LEG_LABELS[item.leg]}</Pill> : null}
                <Pill icon="users">{item.passenger_count ?? 1}</Pill>
                <Pill icon="luggage">{item.luggage_count ?? 0}</Pill>
                {item.child_seats > 0 || item.booster_seats > 0 ? <Pill highlight>👶 Siege{agesLabel(item.child_ages)}</Pill> : null}
                <Pill icon="card">{PAYMENT_LABELS[item.payment_method]}</Pill>
                {item.transport_number ? <Pill highlight>{item.transport_type === 'train' ? 'Train' : 'Vol'} {item.transport_number}</Pill> : null}
              </View>
              <RouteBlock pickup={item.pickup_address} dropoff={item.dropoff_address} />
              {item.client_note ? <ClientNote text={item.client_note} /> : null}
              {item.driver_note ? <ClientNote title="Note de Rennes VTC" text={item.driver_note} /> : null}
              <RideMiniMap
                pickupLat={item.pickup_lat}
                pickupLng={item.pickup_lng}
                dropoffLat={item.dropoff_lat}
                dropoffLng={item.dropoff_lng}
              />
              <FollowTransport ride={item} />
              <RideNotes session={session} rideId={item.id} />
              {permissions.is_owner && forwardFor === item.id ? (
                  <View style={{ gap: 8 }}>
                    <SectionLabel>Dispatcher la course a</SectionLabel>
                    {[{ id: 'all', label: 'Tous les chauffeurs de la gamme (sauf moi)' }, ...colleagues.map((c) => ({ id: c.id, label: `${c.name} - ${VEHICLE_LABELS[c.vehicle_category] ?? c.vehicle_category}${c.online ? ' (en ligne)' : ''}` }))].map((opt) => (
                      <TouchableOpacity key={opt.id} style={[styles.releaseOption, releaseTarget === opt.id && styles.releaseOptionSelected]} onPress={() => setReleaseTarget(opt.id)}>
                        <Text style={releaseTarget === opt.id ? styles.releaseTextSelected : styles.releaseText}>{opt.label}</Text>
                      </TouchableOpacity>
                    ))}
                    <Btn title="Confirmer le dispatch" onPress={() => postRideAction(item.id, 'forward', { assignTo: releaseTarget })} />
                    <Btn title="Annuler" variant="secondary" onPress={() => setForwardFor(null)} />
                  </View>
              ) : (
                <View style={styles.offerBtns}>
                  {permissions.is_owner ? <View style={{ flex: 1 }}><Btn title="Refuser" variant="secondary" icon="xcircle" onPress={() => handleDecline(item.id)} /></View> : null}
                  <View style={{ flex: 1.3 }}><Btn variant="accept" chevron title="Accepter" onPress={() => handleAccept(item.id)} /></View>
                </View>
              )}
              {permissions.is_owner && forwardFor !== item.id ? (
                <TouchableOpacity onPress={() => openForward(item.id)} accessibilityRole="button"><Text style={styles.dispatchLink}>Dispatcher à un collègue</Text></TouchableOpacity>
              ) : null}
            </Card>
          )}
        />
      )}
    </View>
  );
}

// Bouton « Suivre le vol / le train » : ouvre la page du serveur qui renvoie vers le suivi en direct.
function FollowTransport({ ride }) {
  const url = transportUrl(process.env.EXPO_PUBLIC_BACKEND_URL, ride);
  if (!url) return null;
  const kind = ride.transport_type === 'train' ? 'train' : 'vol';
  return <Btn title={`${TRANSPORT_LABELS[kind].follow} ${ride.transport_number}`} variant="secondary" onPress={() => Linking.openURL(url)} />;
}

// Lien discret « Ajouter à l'agenda » : Google Agenda sur Android, fichier agenda (Calendrier Apple) ailleurs.
function AgendaLink({ ride }) {
  const url = agendaUrl(ride, { backendUrl: process.env.EXPO_PUBLIC_BACKEND_URL, platform: Platform.OS, role: 'driver' });
  if (!url) return null;
  return (
    <TouchableOpacity style={styles.agendaLink} onPress={() => Linking.openURL(url)} accessibilityLabel="Ajouter à l'agenda" hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
      <Icon name="calendar" color="m" size={14} />
      <Text style={styles.agendaText}>Ajouter à l'agenda</Text>
    </TouchableOpacity>
  );
}

// Photos de secours, seulement si le modele correspond (sinon pas d'image plutot qu'une mauvaise).
const FALLBACK_PHOTOS = [
  [/camry/i, require('../assets/vehicle-confort.jpg')],
  [/classes*e/i, require('../assets/vehicle-affaires.jpg')],
  [/classes*v/i, require('../assets/vehicle-van.jpg')],
];

// « Vehicule prevu » : le vehicule affecte au chauffeur (et non un modele type de la gamme).
function VehicleBlock({ vehicles, category }) {
  const v = chooseVehicle(vehicles, category);
  if (!v) return null;
  const img = v.photo_url ? { uri: v.photo_url } : FALLBACK_PHOTOS.find(([re]) => re.test(v.display_name))?.[1];
  return (
    <View style={styles.vehicleCard}>
      {img ? <Image source={img} style={styles.vehicleImg} resizeMode="cover" /> : null}
      <View style={styles.vehicleText}>
        <Text style={styles.vehicleLabel}>Véhicule prévu</Text>
        <Text style={styles.vehicleName}>{v.display_name}</Text>
        {VEHICLE_LABELS[category] ? <Text style={styles.vehicleSub}>Course {VEHICLE_LABELS[category]}</Text> : null}
      </View>
    </View>
  );
}

function ClientNote({ text, title = 'Information du client' }) {
  return (
    <View style={styles.noteBox}>
      <SectionLabel>{title}</SectionLabel>
      <Text style={styles.noteText}>{text}</Text>
    </View>
  );
}

const styles = themedStyles(() => ({
  agendaLink: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', opacity: 0.8 },
  agendaText: { color: theme.colors.textMuted, fontSize: 12, textDecorationLine: 'underline' },
  noteBox: { borderWidth: 1, borderColor: theme.colors.accent, borderRadius: 14, padding: 12, gap: 4 },
  noteText: { color: theme.colors.text, fontSize: 15 },
  scroll: { width: '100%', flex: 1, backgroundColor: theme.colors.background },
  activeContent: { padding: 16, gap: 14, paddingBottom: 32 },
  vehicleCard: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 18, borderWidth: 1, borderColor: theme.colors.cardBorder, backgroundColor: theme.colors.card, overflow: 'hidden' },
  vehicleImg: { width: 150, height: 96 },
  vehicleText: { flex: 1, paddingVertical: 8, paddingRight: 12, borderLeftWidth: 2, borderLeftColor: theme.colors.accent, paddingLeft: 12 },
  vehicleLabel: { color: theme.colors.textMuted, fontSize: 13 },
  vehicleName: { color: theme.colors.text, fontSize: 18, fontWeight: '800', marginTop: 2 },
  vehicleSub: { color: theme.colors.textMuted, fontSize: 14, marginTop: 2 },
  offerBtns: { flexDirection: 'row', gap: 10 },
  dispatchLink: { color: theme.colors.textMuted, fontSize: 14, textAlign: 'center', paddingVertical: 8 },
  listScreen: { width: '100%', flex: 1, backgroundColor: theme.colors.background, padding: 16, gap: 14 },
  container: { width: '100%', flex: 1, alignItems: 'center', gap: 12, backgroundColor: theme.colors.background, padding: 16 },
  list: { width: '100%' },
  activeScreen: { width: '100%', flex: 1, backgroundColor: theme.colors.background },
  actionBar: { padding: 12, gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.cardBorder, backgroundColor: theme.colors.background },
  tabRow: { flexDirection: 'row', gap: 12, alignSelf: 'stretch' },
  tab: { flex: 1, borderWidth: 1, borderColor: theme.colors.cardBorder, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 6, alignItems: 'center' },
  tabActive: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
  tabText: { color: theme.colors.textMuted, fontWeight: '600', fontSize: 13, textAlign: 'center' },
  tabTextActive: { color: theme.colors.accentText },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 24, fontWeight: '800', color: theme.colors.text },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  bigPrice: { color: theme.colors.accent, fontSize: 28, fontWeight: '800' },
  dateValue: { color: theme.colors.text, fontSize: 22, fontWeight: '700', marginTop: 2 },
  dateLabel: { color: theme.colors.textMuted, fontSize: 13, fontWeight: '700', letterSpacing: 0.5 },
  rideHeader: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  priceBadge: { borderWidth: 1.5, borderColor: '#15803D', backgroundColor: theme.colors.accentSoft, borderRadius: 18, paddingVertical: 10, paddingHorizontal: 16 },
  clientName: { color: theme.colors.text, fontSize: 18, fontWeight: '700' },
  mutedSmall: { color: theme.colors.textMuted, fontSize: 13 },
  contactRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  error: { color: theme.colors.error },
  priceInput: { borderWidth: 1, borderColor: theme.colors.inputBorder, backgroundColor: theme.colors.input, borderRadius: 12, padding: 12, color: theme.colors.text, fontSize: 18 },
  releaseOption: { borderWidth: 1, borderColor: theme.colors.inputBorder, borderRadius: 12, padding: 12 },
  releaseOptionSelected: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
  releaseText: { color: theme.colors.text },
  releaseTextSelected: { color: theme.colors.accentText, fontWeight: '800' },
  link: { color: theme.colors.accent, textAlign: 'center', marginTop: 4, marginBottom: 12 },
}));
